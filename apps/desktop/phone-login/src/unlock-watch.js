    _startMeshDropApprovalWatch() {
        this._stopMeshDropApprovalWatch();
        const decoder = new TextDecoder();
        let handledUntil = 0;
        this._meshDropApprovalWatch = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 750, () => {
            let approvedUntil;
            try {
                const [, bytes] = GLib.file_get_contents('/run/meshdrop-phone-login/status.json');
                const status = JSON.parse(decoder.decode(bytes));
                if (!this._userName || status.approvedAccount !== this._userName)
                    return GLib.SOURCE_CONTINUE;
                approvedUntil = status.approvedUntil;
                const [, uptime] = GLib.file_get_contents('/proc/uptime');
                if (!(Math.floor(parseFloat(decoder.decode(uptime))) <= approvedUntil))
                    return GLib.SOURCE_CONTINUE;
            } catch {
                return GLib.SOURCE_CONTINUE;
            }
            if (approvedUntil === handledUntil)
                return GLib.SOURCE_CONTINUE;
            handledUntil = approvedUntil;

            // Same PAM path as lifting the curtain by hand: the phone module takes the approval.
            if (this._activePage !== this._promptBox)
                this._showPrompt();
            else
                this._authPrompt?.reset();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopMeshDropApprovalWatch() {
        if (this._meshDropApprovalWatch) {
            GLib.Source.remove(this._meshDropApprovalWatch);
            this._meshDropApprovalWatch = 0;
        }
    }

