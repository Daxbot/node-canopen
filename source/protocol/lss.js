/**
 * @file The errors of the CANopen Layer Setting Services (LSS).
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

/**
 * Errors generated during LSS services.
 *
 * The code is a string that identifies the error:
 * - ERR_LSS_TIMEOUT - the LSS slave did not answer. A time-out is not a
 *   confirmation of the service.
 * - ERR_LSS_FAILURE - the LSS slave confirmed that the service failed.
 *   The properties errorCode and specificErrorCode have the values that
 *   the LSS slave sent.
 * - ERR_LSS_SCAN_FAILED - an error occurred during Fastscan. Try again.
 * - ERR_LSS_BUSY - another LSS service is in progress.
 *
 */
class LssError extends Error {
    /**
     * @param {string} message - error message.
     * @param {object} [options] - optional arguments.
     * @param {string} [options.code] - string that identifies the error
     * (default ERR_LSS_FAILURE).
     * @param {number} [options.errorCode] - error code from the LSS slave.
     * @param {number} [options.specificErrorCode] - implementation
     * specific error code from the LSS slave. It has a meaning only if the
     * error code is 255.
     */
    constructor(message, options = {}) {
        super(message);

        this.name = this.constructor.name;

        /**
         * String that identifies the error.
         *
         * @type {string}
         */
        this.code = options.code || 'ERR_LSS_FAILURE';

        /**
         * Error code from the LSS slave, or undefined if the LSS slave
         * sent none.
         *
         * @type {number | undefined}
         */
        this.errorCode = options.errorCode;

        /**
         * Implementation specific error code from the LSS slave, or
         * undefined if the LSS slave sent none.
         *
         * @type {number | undefined}
         */
        this.specificErrorCode = options.specificErrorCode;
        Error.captureStackTrace(this, this.constructor);
    }
}

module.exports = { LssError };
