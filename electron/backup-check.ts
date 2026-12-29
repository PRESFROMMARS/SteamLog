import {parentPort,workerData} from 'node:worker_threads';
import {validateBackup} from './backup';

// Only open the completed snapshot. The sales connection stays on the main thread.
if(parentPort){
 try{parentPort.postMessage({version:validateBackup(workerData)});}
 catch(error){parentPort.postMessage({error:error instanceof Error?error.message:String(error)});}
}
