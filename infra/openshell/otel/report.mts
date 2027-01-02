// Offline only. Each file contains one uncompressed OTLP/HTTP protobuf request body.
// Export the files from a trusted collector for one gateway and tenant at a time.
import { readFileSync, statSync } from 'node:fs';
import { attributeUsage } from './attribute.mts';
import { decodeLogs } from './logs.mts';
import { decodeTraces } from './traces.mts';
import { validateDeployment } from '../identity.mts';

export function report(logs:Buffer[], traces:Buffer[], deployment?:string) {
    if (deployment!==undefined) validateDeployment(deployment);
    const creations=logs.flatMap(decodeLogs);
    const spans=traces.flatMap(bytes=>decodeTraces(bytes,deployment));
    return attributeUsage(creations,spans);
}

if(import.meta.main) {
    try {
        const args=process.argv.slice(2);
        const start=args.indexOf('--traces');
        if(start<0 || start===args.length-1 || args.lastIndexOf('--traces')!==start) throw Error();
        function load(file:string) {
            const info=statSync(file);
            if(!info.isFile() || info.size>4*1024*1024) throw Error();
            return readFileSync(file);
        }
        const calls=report(args.slice(0,start).map(load),args.slice(start+1).map(load),process.env.FOUNDRY_DEPLOYMENT);
        console.log(JSON.stringify(calls,null,2));
    } catch {
        console.error('Expected OTLP protobuf files from one gateway. Use report.mts [log ...] --traces trace ...');
        process.exitCode=1;
    }
}
