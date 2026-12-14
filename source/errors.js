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
 * @param {function(new:Error, string)} [Type] - error class to create
 * (default Error).
 * @returns {Error} the error. It has the code in the property code.
 * @since 7.0.0
 * @private
 */
function codedError(code, message, Type = Error) {
    const error = new Type(message);
    error.code = code;
    if (Error.captureStackTrace)
        Error.captureStackTrace(error, codedError);

    return error;
}

/**
 * Create a warning. A warning is an Error that has the name Warning, as
 * the warnings of Node.js have. It tells the application that the library
 * ignored or dropped something, and continues.
 *
 * @param {string} code - short name of the problem, for example
 * ERR_FRAME_LENGTH.
 * @param {string} message - description of the problem.
 * @param {string} module - class name of the source, for example SdoServer.
 * @param {Error} [cause] - the error that the library caught.
 * @returns {Error} the warning. It has the properties code and module, and
 * cause if one is given.
 * @since 8.0.0
 * @private
 */
function codedWarning(code, message, module, cause) {
    const warning = new Error(message);
    warning.name = 'Warning';
    warning.code = code;
    warning.module = module;
    if (cause !== undefined)
        warning.cause = cause;

    return warning;
}

module.exports = { codedError, codedWarning };
