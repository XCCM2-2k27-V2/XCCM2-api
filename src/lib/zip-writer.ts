/**
 * @fileoverview Écriture d'archives ZIP minimale (deflate) sans dépendance externe.
 * Utilisée par l'export IMSCC (module 9).
 */
import { deflateRawSync } from "zlib";

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(buf: Buffer): number {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date) {
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
    const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { time, day };
}

export class ZipWriter {
    private entries: { name: string; data: Buffer }[] = [];

    add(name: string, content: string | Buffer) {
        this.entries.push({ name, data: typeof content === "string" ? Buffer.from(content, "utf8") : content });
    }

    toBuffer(): Buffer {
        const { time, day } = dosDateTime(new Date());
        const chunks: Buffer[] = [];
        const central: Buffer[] = [];
        let offset = 0;

        for (const entry of this.entries) {
            const name = Buffer.from(entry.name, "utf8");
            const compressed = deflateRawSync(entry.data);
            const crc = crc32(entry.data);

            const local = Buffer.alloc(30);
            local.writeUInt32LE(0x04034b50, 0);
            local.writeUInt16LE(20, 4); // version needed
            local.writeUInt16LE(0x0800, 6); // UTF-8 names
            local.writeUInt16LE(8, 8); // deflate
            local.writeUInt16LE(time, 10);
            local.writeUInt16LE(day, 12);
            local.writeUInt32LE(crc, 14);
            local.writeUInt32LE(compressed.length, 18);
            local.writeUInt32LE(entry.data.length, 22);
            local.writeUInt16LE(name.length, 26);
            local.writeUInt16LE(0, 28);
            chunks.push(local, name, compressed);

            const header = Buffer.alloc(46);
            header.writeUInt32LE(0x02014b50, 0);
            header.writeUInt16LE(20, 4); // version made by
            header.writeUInt16LE(20, 6);
            header.writeUInt16LE(0x0800, 8);
            header.writeUInt16LE(8, 10);
            header.writeUInt16LE(time, 12);
            header.writeUInt16LE(day, 14);
            header.writeUInt32LE(crc, 16);
            header.writeUInt32LE(compressed.length, 20);
            header.writeUInt32LE(entry.data.length, 24);
            header.writeUInt16LE(name.length, 28);
            header.writeUInt32LE(offset, 42);
            central.push(header, name);

            offset += local.length + name.length + compressed.length;
        }

        const centralBuffer = Buffer.concat(central);
        const end = Buffer.alloc(22);
        end.writeUInt32LE(0x06054b50, 0);
        end.writeUInt16LE(this.entries.length, 8);
        end.writeUInt16LE(this.entries.length, 10);
        end.writeUInt32LE(centralBuffer.length, 12);
        end.writeUInt32LE(offset, 16);

        return Buffer.concat([...chunks, centralBuffer, end]);
    }
}
