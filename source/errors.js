/**
 * @file Helper for errors that have a string code.
 * @author Wilkins White
 * @copyright 2026 Daxbot
 */

/**
 * Create an error that has a string code, as the errors of Node.js have.
 * Use the code to identify the error, because the message can change.
 *
 * @param {string} code - short name of the error, for example
 * ERR_SDO_NOT_MAPPED.
 * @param {string} message - description of the error.
 * @param {Function} [Type] - error class to create.
 * @returns {Error} the error.
 * @private
 */
function codedError(code, message, Type = Error) {
    const error = new Type(message);
    error.code = code;
    if (Error.captureStackTrace)
        Error.captureStackTrace(error, codedError);

    return error;
}

module.exports = exports = { codedError };
