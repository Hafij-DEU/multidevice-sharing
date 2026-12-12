    _startMeshDropApprovalWatch() {
        this._stopMeshDropApprovalWatch();
        const decoder = new TextDecoder();
        this._meshDropApprovalWatch = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 750, () => {
            if (!this.mapped || !this._userSelectionBox.visible || this._user)
                return GLib.SOURCE_CONTINUE;

            let item;
            try {
                const [, bytes] = GLib.file_get_contents('/run/meshdrop-phone-login/status.json');
                const {approvedAccount, approvedUntil} = JSON.parse(decoder.decode(bytes));
                if (!approvedAccount)
                    return GLib.SOURCE_CONTINUE;
                const [, uptime] = GLib.file_get_contents('/proc/uptime');
                if (!(Math.floor(parseFloat(decoder.decode(uptime))) <= approvedUntil))
                    return GLib.SOURCE_CONTINUE;
                item = this._userList.getItemFromUserName(approvedAccount);
            } catch {
                return GLib.SOURCE_CONTINUE;
            }

            if (!item || item.user.locked)
                return GLib.SOURCE_CONTINUE;

            // Use the same PAM authentication path as selecting the account by hand.
            this._meshDropApprovalWatch = 0;
            this._onUserListActivated(item);
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopMeshDropApprovalWatch() {
        if (this._meshDropApprovalWatch) {
            GLib.Source.remove(this._meshDropApprovalWatch);
            this._meshDropApprovalWatch = 0;
        }
    }
