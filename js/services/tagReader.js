(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Services = Lyricsync.Services || {};

    const utf8Decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
    const latin1Decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('iso-8859-1') : null;
    const utf16leDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-16le') : null;
    const utf16beDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-16be') : null;

    function decodeBytes(bytes, encoding) {
        if (!bytes || bytes.length === 0) return '';
        try {
            if (encoding === 'utf-8' && utf8Decoder) return utf8Decoder.decode(bytes);
            if (encoding === 'utf-16le' && utf16leDecoder) return utf16leDecoder.decode(bytes);
            if (encoding === 'utf-16be' && utf16beDecoder) return utf16beDecoder.decode(bytes);
            if (latin1Decoder) return latin1Decoder.decode(bytes);
        } catch (_err) {
            // Fall through to manual Latin-1 decode
        }
        let s = '';
        for (let i = 0; i < bytes.length; i++) {
            s += String.fromCharCode(bytes[i]);
        }
        return s;
    }

    function readAscii(view, offset, length) {
        let s = '';
        const end = Math.min(view.byteLength, offset + length);
        for (let i = offset; i < end; i++) {
            s += String.fromCharCode(view.getUint8(i));
        }
        return s;
    }

    function readSynchsafe32(view, offset) {
        return (
            ((view.getUint8(offset) & 0x7f) << 21) |
            ((view.getUint8(offset + 1) & 0x7f) << 14) |
            ((view.getUint8(offset + 2) & 0x7f) << 7) |
            (view.getUint8(offset + 3) & 0x7f)
        );
    }

    function readUint24BE(view, offset) {
        return (
            (view.getUint8(offset) << 16) |
            (view.getUint8(offset + 1) << 8) |
            view.getUint8(offset + 2)
        );
    }

    function stripNulls(str) {
        return String(str || '')
            .replace(/\0+$/g, '')
            .replace(/^\uFEFF/, '')
            .trim();
    }

    function decodeId3Text(bytes, encodingByte) {
        if (!bytes || bytes.length === 0) return '';
        if (encodingByte === 3) {
            return stripNulls(decodeBytes(bytes, 'utf-8'));
        }
        if (encodingByte === 2) {
            return stripNulls(decodeBytes(bytes, 'utf-16be'));
        }
        if (encodingByte === 1) {
            if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
                return stripNulls(decodeBytes(bytes.subarray(2), 'utf-16be'));
            }
            if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
                return stripNulls(decodeBytes(bytes.subarray(2), 'utf-16le'));
            }
            return stripNulls(decodeBytes(bytes, 'utf-16le'));
        }
        return stripNulls(decodeBytes(bytes, 'iso-8859-1'));
    }

    function findNullTerminator(bytes, startOffset, isDoubleByte) {
        if (isDoubleByte) {
            for (let i = startOffset; i + 1 < bytes.length; i += 2) {
                if (bytes[i] === 0 && bytes[i + 1] === 0) return i;
            }
            return -1;
        }
        for (let i = startOffset; i < bytes.length; i++) {
            if (bytes[i] === 0) return i;
        }
        return -1;
    }

    function parseUsltFrame(bytes) {
        // [encoding:1][lang:3][contentDescriptor\0(\0)][lyricsText]
        if (bytes.length < 5) return '';
        const enc = bytes[0];
        const isDouble = enc === 1 || enc === 2;
        const term = findNullTerminator(bytes, 4, isDouble);
        if (term === -1) return '';
        const textStart = term + (isDouble ? 2 : 1);
        return decodeId3Text(bytes.subarray(textStart), enc);
    }

    function parseSyltFrame(bytes) {
        // [encoding:1][lang:3][timestampFormat:1][contentType:1][descriptor\0(\0)][(text\0(\0) + uint32 timestamp)...]
        if (bytes.length < 8) return null;
        const enc = bytes[0];
        const tsFormat = bytes[4]; // 2 = milliseconds
        if (tsFormat !== 2) return null;

        const isDouble = enc === 1 || enc === 2;
        const step = isDouble ? 2 : 1;
        const descEnd = findNullTerminator(bytes, 6, isDouble);
        if (descEnd === -1) return null;

        let cursor = descEnd + step;
        const lines = [];
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

        while (cursor < bytes.length) {
            const textEnd = findNullTerminator(bytes, cursor, isDouble);
            if (textEnd === -1 || textEnd + step + 4 > bytes.length) break;
            const rawText = decodeId3Text(bytes.subarray(cursor, textEnd), enc).replace(/\r\n?/g, ' ').trim();
            const ms = view.getUint32(textEnd + step, false);
            lines.push({
                text: rawText,
                time: Math.round((ms / 1000) * 100) / 100,
                endTime: null,
                words: null,
            });
            cursor = textEnd + step + 4;
        }

        return lines.length > 0 ? lines : null;
    }

    function parseId3v2(view, result) {
        if (view.byteLength < 10 || readAscii(view, 0, 3) !== 'ID3') return false;
        const major = view.getUint8(3);
        const flags = view.getUint8(5);
        const tagSize = readSynchsafe32(view, 6);
        const endOffset = Math.min(view.byteLength, 10 + tagSize);

        let offset = 10;
        // Skip extended header if present (bit 6)
        if ((flags & 0x40) !== 0 && offset + 4 <= endOffset) {
            const extSize = major === 4 ? readSynchsafe32(view, offset) : view.getUint32(offset, false);
            offset += major === 4 ? extSize : 4 + extSize;
        }

        while (offset < endOffset) {
            let frameId;
            let frameSize;
            let headerLen;

            if (major === 2) {
                if (offset + 6 > endOffset) break;
                frameId = readAscii(view, offset, 3);
                frameSize = readUint24BE(view, offset + 3);
                headerLen = 6;
            } else {
                if (offset + 10 > endOffset) break;
                frameId = readAscii(view, offset, 4);
                frameSize = major === 4 ? readSynchsafe32(view, offset + 4) : view.getUint32(offset + 4, false);
                headerLen = 10;
            }

            if (!frameId || frameId.charCodeAt(0) === 0 || frameSize <= 0) break;
            const dataStart = offset + headerLen;
            const dataEnd = Math.min(endOffset, dataStart + frameSize);
            const payload = new Uint8Array(view.buffer, view.byteOffset + dataStart, dataEnd - dataStart);

            if ((frameId === 'TIT2' || frameId === 'TT2') && payload.length > 1 && !result.title) {
                result.title = decodeId3Text(payload.subarray(1), payload[0]);
            } else if ((frameId === 'TPE1' || frameId === 'TP1') && payload.length > 1 && !result.artist) {
                result.artist = decodeId3Text(payload.subarray(1), payload[0]);
            } else if ((frameId === 'TALB' || frameId === 'TAL') && payload.length > 1 && !result.album) {
                result.album = decodeId3Text(payload.subarray(1), payload[0]);
            } else if (frameId === 'USLT' && !result.lyrics) {
                const text = parseUsltFrame(payload);
                if (text) result.lyrics = text;
            } else if (frameId === 'SYLT' && !result.syncedLyrics) {
                const sylt = parseSyltFrame(payload);
                if (sylt) result.syncedLyrics = sylt;
            }

            offset = dataStart + frameSize;
        }
        return true;
    }

    function parseId3v1(tailView, result) {
        if (!tailView || tailView.byteLength < 128) return false;
        const start = tailView.byteLength - 128;
        if (readAscii(tailView, start, 3) !== 'TAG') return false;

        const bytes = new Uint8Array(tailView.buffer, tailView.byteOffset + start, 128);
        if (!result.title) result.title = stripNulls(decodeBytes(bytes.subarray(3, 33), 'iso-8859-1'));
        if (!result.artist) result.artist = stripNulls(decodeBytes(bytes.subarray(33, 63), 'iso-8859-1'));
        if (!result.album) result.album = stripNulls(decodeBytes(bytes.subarray(63, 93), 'iso-8859-1'));
        return true;
    }

    function parseVorbisCommentBlock(view, offset, maxEnd, result) {
        if (offset + 4 > maxEnd) return false;
        const vendorLen = view.getUint32(offset, true);
        offset += 4 + vendorLen;
        if (offset + 4 > maxEnd) return false;
        const commentCount = view.getUint32(offset, true);
        offset += 4;

        for (let i = 0; i < commentCount && offset + 4 <= maxEnd; i++) {
            const len = view.getUint32(offset, true);
            offset += 4;
            if (offset + len > maxEnd) break;
            const raw = decodeBytes(new Uint8Array(view.buffer, view.byteOffset + offset, len), 'utf-8');
            offset += len;
            const eq = raw.indexOf('=');
            if (eq === -1) continue;
            const key = raw.slice(0, eq).toUpperCase();
            const val = raw.slice(eq + 1).trim();
            if (!val) continue;

            if (key === 'TITLE' && !result.title) result.title = val;
            else if (key === 'ARTIST' && !result.artist) result.artist = val;
            else if (key === 'ALBUM' && !result.album) result.album = val;
            else if ((key === 'LYRICS' || key === 'UNSYNCEDLYRICS') && !result.lyrics) result.lyrics = val;
        }
        return true;
    }

    function parseFlac(view, result) {
        if (view.byteLength < 8 || readAscii(view, 0, 4) !== 'fLaC') return false;
        let offset = 4;
        while (offset + 4 <= view.byteLength) {
            const header = view.getUint8(offset);
            const isLast = (header & 0x80) !== 0;
            const blockType = header & 0x7f;
            const blockLen = readUint24BE(view, offset + 1);
            offset += 4;
            const blockEnd = Math.min(view.byteLength, offset + blockLen);

            if (blockType === 4) {
                parseVorbisCommentBlock(view, offset, blockEnd, result);
                return true;
            }
            offset = blockEnd;
            if (isLast) break;
        }
        return true;
    }

    function parseOgg(view, result) {
        if (view.byteLength < 32 || readAscii(view, 0, 4) !== 'OggS') return false;
        // Scan up to first 64KB for Vorbis (\x03vorbis) or Opus (OpusTags) comment header
        const limit = Math.min(view.byteLength, 65536);
        for (let i = 0; i < limit - 12; i++) {
            if (
                view.getUint8(i) === 0x03 &&
                readAscii(view, i + 1, 6) === 'vorbis'
            ) {
                parseVorbisCommentBlock(view, i + 7, limit, result);
                return true;
            }
            if (readAscii(view, i, 8) === 'OpusTags') {
                parseVorbisCommentBlock(view, i + 8, limit, result);
                return true;
            }
        }
        return false;
    }

    function parseMp4Atoms(view, start, end, result) {
        let offset = start;
        while (offset + 8 <= end) {
            let size = view.getUint32(offset, false);
            const type = readAscii(view, offset + 4, 4);
            let headerSize = 8;
            if (size === 1 && offset + 16 <= end) {
                // 64-bit extended size (read lower 32 bits safely)
                size = view.getUint32(offset + 12, false);
                headerSize = 16;
            } else if (size === 0) {
                size = end - offset;
            }
            if (size < headerSize || offset + size > end + 8) break;
            const atomEnd = Math.min(end, offset + size);
            const bodyStart = offset + headerSize;

            if (type === 'moov' || type === 'udta' || type === 'ilst') {
                parseMp4Atoms(view, bodyStart, atomEnd, result);
            } else if (type === 'meta' && bodyStart + 4 <= atomEnd) {
                // FullBox has 4-byte version/flags before children
                parseMp4Atoms(view, bodyStart + 4, atomEnd, result);
            } else if (type === '\xA9nam' || type === '\xA9ART' || type === '\xA9alb' || type === '\xA9lyr') {
                // Look for child 'data' atom: [size:4]['data':4][type:4][locale:4][utf8Text...]
                let child = bodyStart;
                while (child + 16 <= atomEnd) {
                    const cSize = view.getUint32(child, false);
                    const cType = readAscii(view, child + 4, 4);
                    if (cSize < 8) break;
                    if (cType === 'data' && child + 16 < Math.min(atomEnd, child + cSize)) {
                        const textBytes = new Uint8Array(
                            view.buffer,
                            view.byteOffset + child + 16,
                            Math.min(atomEnd, child + cSize) - (child + 16)
                        );
                        const val = stripNulls(decodeBytes(textBytes, 'utf-8'));
                        if (type === '\xA9nam' && !result.title) result.title = val;
                        else if (type === '\xA9ART' && !result.artist) result.artist = val;
                        else if (type === '\xA9alb' && !result.album) result.album = val;
                        else if (type === '\xA9lyr' && !result.lyrics) result.lyrics = val;
                    }
                    child += cSize;
                }
            }

            offset = atomEnd;
        }
    }

    function parseMp4(view, result) {
        if (view.byteLength < 12 || readAscii(view, 4, 4) !== 'ftyp') return false;
        parseMp4Atoms(view, 0, view.byteLength, result);
        return true;
    }

    /**
     * Pure buffer parser (supports ID3v2, ID3v1, FLAC, OGG Vorbis/Opus, MP4/M4A).
     */
    function parseBuffer(headBuffer, tailBuffer) {
        const result = {
            title: '',
            artist: '',
            album: '',
            lyrics: '',
            syncedLyrics: null,
            source: 'none',
        };

        if (headBuffer && headBuffer.byteLength > 0) {
            const headView = new DataView(headBuffer);
            const matched =
                parseId3v2(headView, result) ||
                parseFlac(headView, result) ||
                parseOgg(headView, result) ||
                parseMp4(headView, result);
            if (!matched && tailBuffer && tailBuffer.byteLength >= 128) {
                parseId3v1(new DataView(tailBuffer), result);
            } else if (tailBuffer && tailBuffer.byteLength >= 128 && (!result.title || !result.artist)) {
                parseId3v1(new DataView(tailBuffer), result);
            }
        }

        if (result.title || result.artist || result.album || result.lyrics || result.syncedLyrics) {
            result.source = 'tags';
        }
        return result;
    }

    function readBlobBuffer(blob) {
        if (typeof blob.arrayBuffer === 'function') {
            return blob.arrayBuffer();
        }
        return new Promise(function (resolve, reject) {
            const reader = new FileReader();
            reader.onload = function () {
                resolve(reader.result);
            };
            reader.onerror = function () {
                reject(new Error('Failed to read audio bytes'));
            };
            reader.readAsArrayBuffer(blob);
        });
    }

    /**
     * Read audio tags from a File object (slicing efficiently for fast parsing on large files).
     */
    function readTags(file, lrc) {
        const fallback = lrc ? lrc.parseMetadataFromFilename(file.name) : { title: '', artist: '' };
        const headSize = Math.min(file.size, 512 * 1024);
        const tailStart = Math.max(0, file.size - 128);

        const headPromise = readBlobBuffer(file.slice(0, headSize));
        const tailPromise =
            file.size >= 128 ? readBlobBuffer(file.slice(tailStart, file.size)) : Promise.resolve(null);

        return Promise.all([headPromise, tailPromise])
            .then(function (buffers) {
                let parsed = parseBuffer(buffers[0], buffers[1]);

                // Some M4A files place 'moov' at the end of the file; inspect last 512KB if needed
                if (
                    parsed.source === 'none' &&
                    file.size > headSize &&
                    /\.(m4a|mp4|aac)$/i.test(file.name || '')
                ) {
                    const tailMoovStart = Math.max(0, file.size - 512 * 1024);
                    return readBlobBuffer(file.slice(tailMoovStart, file.size)).then(function (tailChunk) {
                        const tailView = new DataView(tailChunk);
                        // Scan for 'moov' box in trailing slice
                        for (let i = 4; i + 4 < tailView.byteLength; i++) {
                            if (readAscii(tailView, i, 4) === 'moov') {
                                parseMp4Atoms(tailView, i - 4, tailView.byteLength, parsed);
                                if (parsed.title || parsed.artist || parsed.album || parsed.lyrics) {
                                    parsed.source = 'tags';
                                }
                                break;
                            }
                        }
                        return parsed;
                    });
                }

                return parsed;
            })
            .then(function (parsed) {
                if (!parsed.title && fallback.title) {
                    parsed.title = fallback.title;
                    if (parsed.source === 'none') parsed.source = 'filename';
                }
                if (!parsed.artist && fallback.artist) {
                    parsed.artist = fallback.artist;
                    if (parsed.source === 'none') parsed.source = 'filename';
                }
                return parsed;
            })
            .catch(function () {
                return {
                    title: fallback.title || '',
                    artist: fallback.artist || '',
                    album: '',
                    lyrics: '',
                    syncedLyrics: null,
                    source: fallback.title || fallback.artist ? 'filename' : 'none',
                };
            });
    }

    Lyricsync.Services.TagReader = {
        parseBuffer: parseBuffer,
        readTags: readTags,
    };
})(window);
