(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Core = Lyricsync.Core || {};

    function isEditableElement(target) {
        if (!target) return false;
        const tag = target.tagName;
        return (
            tag === 'INPUT' ||
            tag === 'TEXTAREA' ||
            tag === 'SELECT' ||
            Boolean(target.isContentEditable)
        );
    }

    /**
     * Declarative Command & Keyboard Shortcut Registry.
     * Single source of truth for executing actions, binding keyboard shortcuts,
     * and auto-generating the Help shortcuts list.
     */
    function createCommandRegistry(getContext, options) {
        const commands = [];
        const byIdMap = Object.create(null);
        const onExecute = options && typeof options.onExecute === 'function' ? options.onExecute : null;

        function register(command) {
            if (!command || !command.id || typeof command.run !== 'function') {
                throw new Error('Command must provide an id and run() function.');
            }
            if (byIdMap[command.id]) {
                const idx = commands.indexOf(byIdMap[command.id]);
                if (idx !== -1) commands.splice(idx, 1);
            }
            byIdMap[command.id] = command;
            commands.push(command);
            return command;
        }

        function execute(id, arg) {
            const cmd = byIdMap[id];
            if (!cmd) return false;
            const ctx = getContext ? getContext() : {};
            if (typeof cmd.when === 'function' && !cmd.when(ctx)) {
                return false;
            }
            if (onExecute) onExecute(cmd.id, 'execute');
            cmd.run(ctx, arg);
            return true;
        }

        function listHelpEntries() {
            return commands
                .filter(function (cmd) {
                    return Boolean(cmd.shortcutDisplay && cmd.description);
                })
                .map(function (cmd) {
                    return {
                        id: cmd.id,
                        shortcut: cmd.shortcutDisplay,
                        description: cmd.description,
                    };
                });
        }

        function handleKeydown(event) {
            const ctx = getContext ? getContext() : {};
            const editable = isEditableElement(event.target);

            for (let i = 0; i < commands.length; i++) {
                const cmd = commands[i];
                if (typeof cmd.matches !== 'function') continue;
                if (!cmd.allowInInput && editable) continue;
                if (!cmd.allowRepeat && event.repeat) continue;
                if (!cmd.matches(event)) continue;
                if (typeof cmd.when === 'function' && !cmd.when(ctx, event)) continue;

                if (cmd.preventDefault !== false) {
                    event.preventDefault();
                }
                if (onExecute) onExecute(cmd.id, 'keydown:' + event.key);
                cmd.run(ctx, event);
                return true;
            }
            return false;
        }

        function attach(targetDocument) {
            const doc = targetDocument || document;
            doc.addEventListener('keydown', handleKeydown);
            return function detach() {
                doc.removeEventListener('keydown', handleKeydown);
            };
        }

        return {
            register: register,
            execute: execute,
            listHelpEntries: listHelpEntries,
            handleKeydown: handleKeydown,
            attach: attach,
            isEditableElement: isEditableElement,
        };
    }

    Lyricsync.Core.createCommandRegistry = createCommandRegistry;
})(window);
