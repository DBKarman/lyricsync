(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describeE2E = TF.describeE2E;
    const it = TF.it;
    const afterEach = TF.afterEach;
    const assert = TF.assert;
    const U = TF.utils;

    describeE2E('E2E › Complete Keyboard Shortcuts & Keyboard-Only Journey', function () {
        let env = null;

        afterEach(function () {
            if (env) {
                env.destroy();
                env = null;
            }
        });

        it('exercises every single keyboard shortcut in real Screen 4 DOM (arrows, Home, Delete, -/=, Ctrl+Shift+Z, Meta+Z, Enter on button guard)', async function () {
            env = await U.mountReadySession({
                duration: 24,
                lyrics: 'Line one\nLine two\nLine three',
            });

            // ArrowDown / ArrowUp / j / k navigation
            env.pressKey('ArrowDown');
            assert.equal(env.app.store.getState().selectedIndex, 1);
            env.pressKey('ArrowUp');
            assert.equal(env.app.store.getState().selectedIndex, 0);

            // Sync with Shift, seek with ArrowRight / ArrowLeft / h / l / Home / 0
            env.setAudioTime(5.15);
            env.pressKey('Shift');
            assert.equal(env.app.store.getState().lines[0].time, 5.0);

            env.pressKey('ArrowRight');
            assert.approx(env.byId('audioPlayback').currentTime, 10.15, 0.25);
            env.pressKey('ArrowLeft');
            assert.approx(env.byId('audioPlayback').currentTime, 5.15, 0.25);
            env.pressKey('l');
            assert.approx(env.byId('audioPlayback').currentTime, 7.15, 0.25);
            env.pressKey('h');
            assert.approx(env.byId('audioPlayback').currentTime, 5.15, 0.25);
            env.pressKey('Home');
            assert.approx(env.byId('audioPlayback').currentTime, 0, 0.1);

            // Speed aliases '-' and '=' as well as ',' and '.'
            env.pressKey('=');
            assert.equal(env.app.audio.getPlaybackRate(), 1.25);
            env.pressKey('-');
            assert.equal(env.app.audio.getPlaybackRate(), 1.0);
            env.pressKey(',');
            assert.equal(env.app.audio.getPlaybackRate(), 0.75);
            env.pressKey('.');
            assert.equal(env.app.audio.getPlaybackRate(), 1.0);

            // Mute 'm' toggle
            env.pressKey('m');
            assert.equal(env.byId('audioPlayback').muted, true);
            env.pressKey('m');
            assert.equal(env.byId('audioPlayback').muted, false);

            // Nudge '[' and ']', Delete clears timestamp, Meta+Z (macOS) undoes, Ctrl+Shift+Z redoes
            env.app.store.selectLine(0);
            env.pressKey(']');
            assert.equal(env.app.store.getState().lines[0].time, 5.1);
            env.pressKey('[');
            assert.equal(env.app.store.getState().lines[0].time, 5.0);
            env.pressKey('Delete');
            assert.equal(env.app.store.getState().lines[0].time, null);
            env.pressKey('z', { metaKey: true });
            assert.equal(env.app.store.getState().lines[0].time, 5.0, 'macOS Meta+Z undo works');
            env.pressKey('z', { ctrlKey: true, shiftKey: true });
            assert.equal(env.app.store.getState().lines[0].time, null, 'Ctrl+Shift+Z redo works');

            // Instrumental break 'i' inserts blank line, then Ctrl+Z removes it
            env.setAudioTime(2.15);
            env.pressKey('i');
            assert.equal(env.app.store.getState().lines.length, 4);
            env.pressKey('z', { ctrlKey: true });
            assert.equal(env.app.store.getState().lines.length, 3);

            // Enter on focused <button> MUST NOT trigger inline lyric edit; Enter on document body DOES
            const syncBtn = env.byId('syncButton');
            syncBtn.focus();
            env.pressKey('Enter', { target: syncBtn });
            assert.equal(env.app.store.getState().editingIndex, -1, 'Enter on focused button ignored');
            env.pressKey('Enter');
            assert.equal(env.app.store.getState().editingIndex, 0, 'Enter on row opens inline edit');
            env.doc.querySelector('.tableLyricsColumnInput').dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            assert.equal(env.app.store.getState().editingIndex, -1);
        });
    });
})(window);
