/* eslint no-console: "off" */

/**
 * Shared code of the CANopenNode interop scripts.
 *
 * Each script runs a node-canopen Device and canopend, the CANopenLinux
 * device, on one vcan interface. The script controls canopend with its
 * CiA 309-3 ASCII gateway on a local socket, and reads the log lines that
 * canopend prints. It prints a PASS or FAIL line for each check, and a
 * SUMMARY line at the end.
 */

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { OUT, CHANNEL, openDevice } = require('../node/common');

/** Node-ID of the node-canopen device. */
const NODE_ID = 0x0A;

/** Node-ID of canopend. */
const CANOPEND_ID = 0x0B;

/** Path of the object dictionary of canopend. */
const CANOPEND_EDS = path.join(__dirname, 'od', 'device.eds');

/** Path of the canopend program that build.sh makes. */
const CANOPEND = path.resolve(process.env.CANOPEND
    || path.join(OUT, 'canopend'));

/** Folder of the storage files that canopend starts with. */
const STORAGE = path.join(OUT, 'canopend_storage');

/**
 * Wait for a time.
 *
 * @param {number} ms - time in milliseconds.
 * @returns {Promise<void>} resolves after the time.
 */
function delay(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

/**
 * Wait until a function returns a value that is not undefined.
 *
 * @param {function(): *} fn - function to poll.
 * @param {number} [ms] - time limit.
 * @returns {Promise<*>} the value, or undefined after the time limit.
 */
async function poll(fn, ms = 3000) {
    const end = Date.now() + ms;
    for (;;) {
        const value = fn();
        if (value !== undefined)
            return value;
        if (Date.now() > end)
            return undefined;
        await delay(10);
    }
}

/**
 * Wait for an event, or for a time limit.
 *
 * @param {object} emitter - the EventEmitter.
 * @param {string} event - event name.
 * @param {function(*): boolean} [match] - selects the event.
 * @param {number} [ms] - time limit.
 * @returns {Promise<*>} the event value, or undefined after the time limit.
 */
function waitEvent(emitter, event, match = () => true, ms = 3000) {
    return new Promise((resolve) => {
        let timer = null;
        let listener = null;
        const done = (value) => {
            clearTimeout(timer);
            emitter.removeListener(event, listener);
            resolve(value);
        };
        listener = (value) => {
            if (match(value))
                done(value);
        };
        timer = setTimeout(() => done(undefined), ms);
        emitter.on(event, listener);
    });
}

/**
 * canopend, with its ASCII gateway on a local socket.
 *
 * Never give canopend the option -r. With -r, the NMT command reset node
 * restarts the computer.
 */
class Canopend {
    /**
     * Start canopend and connect to its gateway.
     *
     * @param {object} [args] - arguments.
     * @param {number} [args.nodeId] - node-ID, or 0xFF for an LSS slave
     * that has no node-ID.
     * @param {string} [args.name] - name of the run, for the files.
     * @param {boolean} [args.stored] - start with stored parameters. If
     * false, canopend has no storage files and reports an error.
     * @returns {Promise<Canopend>} the running canopend.
     */
    static async start(args = {}) {
        const { stored = true } = args;
        if (stored)
            await Canopend._prepareStorage();

        const c = new Canopend(args);
        await c._connect();
        return c;
    }

    /**
     * Make the storage files of canopend once. Without the files, canopend
     * reports an error, and with the error it does not enter OPERATIONAL.
     * As the CANopenLinux README tells, canopend stores its parameters
     * (0x1010 sub-index 1) and restarts. build.sh deletes the files.
     *
     * @private
     */
    static async _prepareStorage() {
        if (fs.existsSync(path.join(STORAGE, 'storage_od_comm.persist')))
            return;

        const c = new Canopend({ name: 'storage', stored: false });
        try {
            await c._connect();
            const res = await c.command(
                `0x${CANOPEND_ID.toString(16)} w 0x1010 1 vs save`);
            if (res !== 'OK')
                throw new Error(`store parameters: ${res}`);
        }
        finally {
            await c.stop();
        }

        fs.rmSync(STORAGE, { recursive: true, force: true });
        fs.mkdirSync(STORAGE, { recursive: true });
        for (const file of fs.readdirSync(c.dir)) {
            if (file.startsWith('storage_')) {
                fs.copyFileSync(path.join(c.dir, file),
                    path.join(STORAGE, file));
            }
        }
    }

    /**
     * Start canopend. Use Canopend.start(), which also connects to the
     * gateway.
     *
     * @param {object} args - arguments.
     * @param {number} [args.nodeId] - node-ID.
     * @param {string} [args.name] - name of the run, for the files.
     * @param {boolean} [args.stored] - start with stored parameters.
     * @private
     */
    constructor({
        nodeId = CANOPEND_ID, name = 'canopend', stored = true,
    }) {
        const dir = path.join(OUT, 'canopend_run', name);
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(dir, { recursive: true });
        if (stored) {
            for (const file of fs.readdirSync(STORAGE))
                fs.copyFileSync(path.join(STORAGE, file), path.join(dir, file));
        }

        this.dir = dir;

        this.socketPath = path.join(dir, 'gateway.sock');
        this.lines = [];
        this.exitCode = undefined;
        this._waiters = [];
        this._sequence = 0;
        this._pending = null;
        this._queue = Promise.resolve();
        this._buffer = '';

        // A new folder for each run, so that canopend starts from the
        // default values of its object dictionary.
        const args = [
            CHANNEL,
            '-i', String(nodeId),
            '-c', `local-${this.socketPath}`,
            '-s', path.join(dir, 'storage_'),
        ];
        this.process = spawn(CANOPEND, args, { cwd: dir });
        this.exited = new Promise((resolve) => {
            this.process.on('exit', (code, signal) => {
                this.exitCode = code ?? signal;
                resolve(this.exitCode);
            });
        });

        let rest = '';
        const onData = (data) => {
            rest += data.toString();
            const parts = rest.split('\n');
            rest = parts.pop();
            for (const line of parts) {
                console.log(`LOG ${line}`);
                this.lines.push(line);
                this._waiters = this._waiters.filter((w) => !w(line));
            }
        };
        this.process.stdout.on('data', onData);
        this.process.stderr.on('data', onData);
    }

    /**
     * Connect to the gateway socket.
     *
     * @private
     */
    async _connect() {
        const end = Date.now() + 5000;
        for (;;) {
            try {
                this.socket = await new Promise((resolve, reject) => {
                    const s = net.connect(this.socketPath);
                    s.once('connect', () => resolve(s));
                    s.once('error', reject);
                });
                break;
            }
            catch (e) {
                if (Date.now() > end || this.exitCode !== undefined)
                    throw new Error(`no gateway: ${e.message}`, { cause: e });
                await delay(20);
            }
        }

        this.socket.on('data', (data) => {
            this._buffer += data.toString();
            let i;
            while ((i = this._buffer.indexOf('\r\n')) >= 0) {
                const line = this._buffer.slice(0, i);
                this._buffer = this._buffer.slice(i + 2);
                const m = /^\[(\d+)\]\s?(.*)$/.exec(line);
                if (m && this._pending && Number(m[1]) === this._pending.seq)
                    this._pending.resolve(m[2]);
            }
        });
        this.socket.on('error', () => {});
    }

    /**
     * Send one gateway command, and wait for its response.
     *
     * @param {string} command - command without the sequence number, for
     * example "0x0A r 0x1000 0 u32".
     * @param {number} [ms] - time limit for the response.
     * @returns {Promise<string>} the response text after "[n] ".
     * @throws {Error} if no response came.
     */
    command(command, ms = 5000) {
        const send = async () => {
            const seq = ++this._sequence;
            const response = new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error(
                    `no response to "${command}"`)), ms);
                this._pending = {
                    seq,
                    resolve: (text) => {
                        clearTimeout(timer);
                        resolve(text);
                    },
                };
            });
            this.socket.write(`[${seq}] ${command}\r\n`);
            try {
                return await response;
            }
            finally {
                this._pending = null;
            }
        };

        const result = this._queue.then(send);
        this._queue = result.catch(() => {});
        return result;
    }

    /**
     * Wait for a log line of canopend. The search starts at a line number,
     * so that a line that came before the wait also counts.
     *
     * @param {RegExp} pattern - pattern of the line.
     * @param {object} [options] - options.
     * @param {number} [options.from] - first line number to search.
     * @param {number} [options.ms] - time limit.
     * @returns {Promise<Array<string> | undefined>} the match, or
     * undefined after the time limit.
     */
    waitLog(pattern, { from = 0, ms = 3000 } = {}) {
        for (const line of this.lines.slice(from)) {
            const m = pattern.exec(line);
            if (m)
                return Promise.resolve(m);
        }

        return new Promise((resolve) => {
            let timer = null;
            const waiter = (line) => {
                const m = pattern.exec(line);
                if (m) {
                    clearTimeout(timer);
                    resolve(m);
                }
                return Boolean(m);
            };
            timer = setTimeout(() => {
                this._waiters = this._waiters.filter((w) => w !== waiter);
                resolve(undefined);
            }, ms);
            this._waiters.push(waiter);
        });
    }

    /** Stop canopend. */
    async stop() {
        if (this.socket)
            this.socket.destroy();
        if (this.exitCode === undefined) {
            this.process.kill('SIGTERM');
            await Promise.race([this.exited, delay(2000)]);
            if (this.exitCode === undefined)
                this.process.kill('SIGKILL');
        }
    }
}

/**
 * The PASS and FAIL lines of one script.
 */
class Report {
    constructor() {
        this.passed = 0;
        this.failed = 0;
    }

    /**
     * Print one result line.
     *
     * @param {string} name - check name.
     * @param {boolean} ok - result.
     * @param {string} [detail] - more text.
     * @returns {boolean} ok.
     */
    check(name, ok, detail = '') {
        if (ok)
            this.passed += 1;
        else
            this.failed += 1;
        console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`.trimEnd());
        return ok;
    }

    /**
     * Print a SKIP line for a check that the peer cannot do.
     *
     * @param {string} name - check name.
     * @param {string} reason - why the check is skipped.
     */
    skip(name, reason) {
        console.log(`SKIP ${name} ${reason}`);
    }

    /**
     * Compare two values.
     *
     * @param {string} name - check name.
     * @param {*} actual - value that the test got.
     * @param {*} expected - value that the test wants.
     * @returns {boolean} true if the values are equal.
     */
    equal(name, actual, expected) {
        const text = (v) => {
            if (typeof v === 'bigint')
                return `${v}n`;
            if (typeof v === 'string' && v.length > 64)
                v = Buffer.from(v);
            else if (!Buffer.isBuffer(v))
                return JSON.stringify(v);
            if (v.length <= 32)
                return `<${v.toString('hex')}>`;
            const hash = crypto.createHash('sha1').update(v).digest('hex');
            return `<${v.length} bytes sha1 ${hash.slice(0, 12)}>`;
        };
        const ok = text(actual) === text(expected);
        return this.check(name, ok, ok ? `value=${text(actual)}`
            : `value=${text(actual)} expected=${text(expected)}`);
    }

    /**
     * Run a step, and report an exception as a FAIL line.
     *
     * @param {string} name - check name.
     * @param {function(): Promise<*>} fn - the step.
     * @returns {Promise<*>} the result of the step, or undefined.
     */
    async attempt(name, fn) {
        try {
            return await fn();
        }
        catch (e) {
            this.check(name, false, `${e.name}: ${e.message}`);
            return undefined;
        }
    }
}

/**
 * Run the main function of a script. The function gets the report and
 * returns a list of cleanup functions. The script prints the SUMMARY line,
 * runs the cleanup and exits.
 *
 * @param {function(Report, function(function(): *): void): Promise<void>}
 * main - the test. Its second argument adds a cleanup function.
 */
function run(main) {
    const report = new Report();
    const cleanups = [];
    const atExit = (fn) => cleanups.push(fn);

    const finish = async () => {
        for (const fn of cleanups.reverse()) {
            try {
                await fn();
            }
            catch {
                // Go on with the other cleanup functions.
            }
        }
        console.log(`SUMMARY passed=${report.passed} failed=${report.failed}`);
        process.exit(report.failed ? 1 : 0);
    };

    // A limit for the complete script, so that a hang cannot stop CI.
    setTimeout(() => {
        report.check('script_time_limit', false, 'the script did not end');
        finish();
    }, 120000).unref();

    main(report, atExit)
        .catch((e) => report.check('script', false, e.stack))
        .then(finish);
}

module.exports = {
    NODE_ID,
    CANOPEND_ID,
    CANOPEND_EDS,
    Canopend,
    Report,
    delay,
    poll,
    waitEvent,
    openDevice,
    run,
};
