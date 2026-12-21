/*
 * Compile-only test of the generated declarations in the types folder. It
 * imports the package by its name, through the "exports" field in
 * package.json, as a TypeScript user does. Run it with "npm run test:types".
 */
import {
    Device, ObjectDictionary, DataObject, DataType, AccessType, ObjectType,
    NmtState, NmtCommand, SdoCode, SdoError, EmcyMessage, EmcyCode, LssMode,
    LssError, calculateCrc, rawToType, typeToRaw, dateToTime,
} from 'canopen';

const od: ObjectDictionary = ObjectDictionary.fromFile('device.eds');
const device = new Device({
    nodeId: 0xA, od, loopback: true,
    send: (frame) => { const id: number = frame.id; const d: Buffer = frame.data; },
});
const lssSlave = new Device({ nodeId: null, enableLss: true });
device.on('message', (m: { id: number, data: Buffer }) => m.id);
device.receive({ id: 0x80, data: Buffer.alloc(0) });
device.start();

const state: number = device.state;
const operational: boolean = state === NmtState.OPERATIONAL;
device.nmt.sendInternalCommand(NmtCommand.RESET_NODE);

const entry: DataObject | undefined = od.getEntry(0x1000);
const index: number | undefined = entry?.index;
const name: string | undefined = entry?.parameterName;
const sub: DataObject | undefined = entry?.at(1);

od.addEntry(0x2000, { parameterName: 'x', dataType: DataType.UNSIGNED8, accessType: AccessType.READ_WRITE, objectType: ObjectType.VAR });
od.addEntry(0x2002, { parameterName: 'x', dataType: DataType.UNSIGNED8, objectType: ObjectType.ARRAY, compactSubObj: 3 });
od.setHeartbeatProducerTime(500, { saveDefault: true });
od.setErrorRegister({ generic: true });
od.setErrorRegister(0);
od.setIdentity({ vendorId: 1 });
const id = od.getIdentity();
const vendor: number | undefined = id?.vendorId;
for (const o of od) { const k: string = o.key; }
for (const i of od.keys()) { const n: number = i; }
const tpdos = od.getTransmitPdos();
const cob: number = tpdos[0].cobId;
const mapped: DataObject | null = tpdos[0].mapping[0].object;
od.addTransmitPdo({ cobId: 0x180, dataObjects: [entry!] });
od.removeTransmitPdo({ index: 0x1800 });
od.removeTransmitPdo(0x180);
device.od.setValue(0x1000, 0, 0);
const v = device.od.getValue(0x1000);
device.raiseFault(0x1000, { register: { manufacturer: true } });
device.pdo.write(1);
device.pdo.write({ cobId: 0x180 });
device.emcy.write(EmcyCode.CAN_OVERRUN, { info: Buffer.alloc(5) });
device.sync.write();
device.time.write(new Date());

async function sdo(): Promise<void> {
    const value = await device.sdoClient.upload({ nodeId: 0xB, index: 0x1000, dataType: DataType.UNSIGNED32 });
    await device.sdoClient.download({ nodeId: 0xB, index: 0x1000, data: 1, dataType: DataType.UNSIGNED32 });
    const s: number = await device.nmt.getNodeState(0xB, { timeout: 10 });
    const found = await device.lssMaster.fastscan({ skip: ['serialNumber'] });
    if (found) {
        const p: number | undefined = found.productCode;
        await device.lssMaster.switchModeSelective(await device.lssMaster.inquireLssAddress());
    }
    device.lssMaster.switchModeGlobal(LssMode.CONFIGURATION);
}

const error = new SdoError(SdoCode.TIMEOUT, 0x1000);
const isError: boolean = error instanceof Error;
const le: string = new LssError('x').code;
const em = new EmcyMessage({ code: 0x1000 });
const crc: number = calculateCrc(Buffer.alloc(4));
const raw: Buffer | undefined = typeToRaw(1, DataType.UNSIGNED8);
const { days, ms } = dateToTime(new Date());
const d2: number = days + ms;

// @ts-expect-error Device has no method of this name.
device.notAMethod();
// @ts-expect-error The node-ID is a number.
device.nodeId = 'ten';
// @ts-expect-error parameterName is mandatory.
od.addEntry(0x2001, { dataType: DataType.UNSIGNED8 });
// @ts-expect-error index is mandatory.
device.sdoClient.upload({ nodeId: 1 });
// @ts-expect-error unknown flag.
od.setErrorRegister({ generik: true });
// @ts-expect-error vendorId cannot be skipped.
device.lssMaster.fastscan({ skip: ['vendorId'] });

// Each class has an event map, and a module map has the Protocol events.
device.nmt.on('heartbeatEvent', (e) => { const n: number = e.nodeId; });
device.pdo.on('warning', (w: Error) => w.message);
od.on('newRpdo', (pdo) => { const c: number = pdo.cobId; });
// @ts-expect-error The payload of changeState is an NmtState.
device.nmt.on('changeState', (s: string) => s);
// @ts-expect-error Device has no event of this name.
device.on('changeState', () => {});

export { operational, index, name, sub, vendor, cob, mapped, v, sdo, isError, le, em, crc, raw, d2, rawToType };
