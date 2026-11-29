// Contract between AppTriggerManager and an app-event broker (such as the local IMAP IDLE email broker).
export class BrokerError extends Error {
    status;
    retryAfterS;
    constructor(message, status, retryAfterS) {
        super(message);
        this.status = status;
        this.retryAfterS = retryAfterS;
    }
    /** The service or the network failed; the same call can work later. */
    get transient() {
        return this.status === 0 || this.status === 429 || this.status >= 500;
    }
}
