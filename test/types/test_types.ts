/*
 * Compile-only check of the generated declarations in types/. It uses the
 * package the way a TypeScript user does, through the "types" field in
 * package.json. Run it with "npm run test:types".
 */
import {
    Device,
    ObjectDictionary,
    DataObject,
    DataType,
    NmtState,
    SdoCode,
    SdoError,
    EmcyMessage,
    calculateCrc,
} from '../..';

const od: ObjectDictionary = ObjectDictionary.fromFile('device.eds');
const device = new Device({ id: 0xA, od, loopback: true });

device.start();
device.on('message', (m: { id: number, data: Buffer }) => m.id);

const state: number = device.state;
const operational: boolean = state === NmtState.OPERATIONAL;

const entry: DataObject | null = od.getEntry(0x1000);
const index: number | undefined = entry?.index;

od.setHeartbeatProducerTime(500);
device.setValue(0x1000, 0);

const upload: Promise<unknown> = device.sdo.upload({
    deviceId: 0xB,
    index: 0x1000,
    subIndex: 0,
    dataType: DataType.UNSIGNED32,
});

const error = new SdoError(SdoCode.TIMEOUT, 0x1000);
const isError: boolean = error instanceof Error;

const crc: number = calculateCrc(Buffer.alloc(4));

// @ts-expect-error Device has no method of this name.
device.notAMethod();

// @ts-expect-error The id is a number.
device.id = 'ten';

export {
    operational,
    index,
    upload,
    isError,
    crc,
    EmcyMessage,
};
