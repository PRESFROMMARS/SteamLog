// Called only through local.cjs, after its local cache/home/temp environment is installed.
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..');
const sqliteBinary=path.join('node_modules','better-sqlite3','prebuilds','win32-x64.node');

function safeOutput(folder){if(fs.existsSync(path.join(folder,'data')))throw Error('This build output contains runtime data. Preserve that deployment and build in a clean project/output folder. SteamLog will not erase its data directory.');}
function run(command,args,cwd,{capture=false}={}){
 const result=spawnSync(command,args,{cwd,stdio:capture?'pipe':'inherit',encoding:'utf8',windowsHide:true});
 if(result.error)throw result.error;
 if(result.status!==0)throw Error(`Windows packaging command failed (${result.status}): ${path.basename(command)} ${args[0]}\n${result.stderr??''}`);
 return result.stdout;
}

function assertPE(file){
 const fd=fs.openSync(file,'r');
 try{
  const dos=Buffer.alloc(64),header=Buffer.alloc(6);
  if(fs.readSync(fd,dos,0,dos.length,0)!==dos.length||dos.toString('ascii',0,2)!=='MZ')throw Error(`Not a Windows PE file: ${file}`);
  const offset=dos.readUInt32LE(0x3c);
  if(fs.readSync(fd,header,0,header.length,offset)!==header.length||header.toString('ascii',0,4)!=='PE\0\0'||header.readUInt16LE(4)!==0x8664)
   throw Error(`Expected a Windows AMD64 PE file: ${file}`);
 }finally{fs.closeSync(fd);}
}

function embedAppIcon(file){
 const {Data,NtExecutable,NtExecutableResource,Resource}=require('resedit');
 const exe=NtExecutable.from(fs.readFileSync(file));
 const resources=NtExecutableResource.from(exe);
 const icon=Data.IconFile.from(fs.readFileSync(path.join(root,'resources','icons','steamlog.ico')));
 const images=icon.icons.map(item=>item.data);
 const groups=Resource.IconGroupEntry.fromEntries(resources.entries);
 if(!groups.length)throw Error('Windows executable has no icon group to replace.');
 for(const {id,lang} of groups)Resource.IconGroupEntry.replaceIconsForResource(resources.entries,id,lang,images);
 resources.outputResource(exe);
 fs.writeFileSync(file,Buffer.from(exe.generate()));
}

function verifyAppArchive(asar,version){
 const {extractFile}=require('@electron/asar');
 const manifest=JSON.parse(extractFile(asar,'package.json').toString('utf8'));
 if(manifest.version!==version)throw Error(`Packaged application version ${manifest.version} does not match ${version}.`);

 const source=fs.readFileSync(path.join(root,'electron','database.ts'),'utf8');
 const schema=source.match(/\bexport const LEDGER_SCHEMA_VERSION\s*=\s*(\d+)/)?.[1];
 const packagedDatabase=extractFile(asar,'dist-electron/database.js').toString('utf8');
 const packagedSchema=packagedDatabase.match(/\bexports\.LEDGER_SCHEMA_VERSION\s*=\s*(\d+)/)?.[1];
 if(!schema||schema!==packagedSchema)throw Error(`Packaged ledger schema ${packagedSchema} does not match source schema ${schema}.`);

 for(const name of ['dist/index.html','dist-electron/database.js','dist-electron/main.js','dist-electron/preload.js',
  'dist-electron/filling-inventory.js','dist-electron/raw-input.js','dist-electron/win-raw-scanner.js','dist-electron/recovery.js',
  'dist-electron/analytics.js','dist-electron/backup.js','dist-electron/backup-check.js','dist-electron/mirror.js','dist-electron/preparation.js']){
  if(!extractFile(asar,name).equals(fs.readFileSync(path.join(root,name))))throw Error(`Archive contains a stale ${name}.`);
 }
 const index=extractFile(asar,'dist/index.html').toString('utf8');
 const rendererAssets=[...index.matchAll(/(?:src|href)="\.\/(assets\/[^"\s]+)"/g)].map(match=>`dist/${match[1]}`);
 if(!rendererAssets.some(name=>name.endsWith('.js'))||!rendererAssets.some(name=>name.endsWith('.css')))throw Error('Renderer assets missing from packaged index.');
 for(const name of rendererAssets){
  if(!extractFile(asar,name).equals(fs.readFileSync(path.join(root,name))))throw Error(`Archive contains a stale ${name}.`);
 }
 return schema;
}

async function sha256(file){
 const hash=createHash('sha256');
 for await(const block of fs.createReadStream(file))hash.update(block);
 return hash.digest('hex');
}

function verifyZip(archiver,working,archive,folder,expectedPaths){
 run(archiver,['t','-bd',archive],working);
 const listing=run(archiver,['l','-sccUTF-8','-slt','-ba',archive],working,{capture:true});
 const entries=[...listing.matchAll(/^Path = (.+)$/gm)].map(match=>match[1].trim().replaceAll('\\','/'));
 if(entries.some(entry=>entry!==folder&&!entry.startsWith(`${folder}/`))||
  entries.some(entry=>entry===`${folder}/data`||entry.startsWith(`${folder}/data/`)||/\.(?:db|sqlite3)(?:-wal|-shm)?$/i.test(entry)))
  throw Error('Windows ZIP includes entries outside the portable folder or runtime ledger data.');
 for(const entry of expectedPaths){
  const archivePath=`${folder}/${entry.replaceAll('\\','/')}`;
  if(!entries.includes(archivePath))throw Error(`File missing from Windows ZIP: ${archivePath}`);
 }
}

module.exports=async function packWindows(){
 const {version,devDependencies}=require(path.join(root,'package.json'));
 const electronVersion=require(path.join(root,'node_modules','electron','package.json')).version;
 if(electronVersion!==devDependencies.electron)throw Error('Installed Electron does not match the locked package. Run npm ci first.');
 const npm=process.env.npm_execpath;
 if(!npm||!fs.existsSync(npm))throw Error('Run npm run pack:win-dir through scripts/npm-local.sh or npm-local.ps1.');
 const {path7za}=require('7zip-bin');
 const cache=path.join(root,'.cache'),release=path.join(root,'release');
 const folder=`SteamLog-${version}-win-x64`,destination=path.join(release,folder),zipName=`${folder}.zip`;
 safeOutput(destination);
 fs.mkdirSync(cache,{recursive:true});
 const working=fs.mkdtempSync(path.join(cache,'win-package-'));
 try{
  const appStage=path.join(working,'app'),builderStage=path.join(working,'builder');
  fs.mkdirSync(appStage);
  for(const name of ['package.json','package-lock.json'])fs.copyFileSync(path.join(root,name),path.join(appStage,name));
  run(process.execPath,[npm,'ci','--omit=dev','--ignore-scripts','--prefer-offline','--no-audit','--no-fund',
   '--cache='+path.join(cache,'npm'),'--prefix='+appStage],appStage);
  assertPE(path.join(appStage,sqliteBinary));
  const prebuilds=path.dirname(path.join(appStage,sqliteBinary));
  for(const name of fs.readdirSync(prebuilds)){
   if(name.endsWith('.node')&&name!=='win32-x64.node')fs.unlinkSync(path.join(prebuilds,name));
  }
  for(const name of ['dist','dist-electron'])fs.cpSync(path.join(root,name),path.join(appStage,name),{recursive:true,filter:source=>!source.endsWith('test.js')});

  const {build,Platform,Arch}=require('electron-builder');
  const config={extends:path.join(root,'electron-builder.json'),electronVersion,directories:{app:appStage,output:builderStage}};
  const electronCache=process.env.ELECTRON_CACHE??path.join(cache,'electron');
  if(fs.existsSync(path.join(electronCache,`electron-v${electronVersion}-win32-x64.zip`)))config.electronDist=electronCache;
  await build({projectDir:root,targets:Platform.WINDOWS.createTarget(['dir'],Arch.x64),config,publish:'never'});
  const portable=path.join(working,folder);
  fs.renameSync(path.join(builderStage,'win-unpacked'),portable);

  const exe=path.join(portable,'SteamLog.exe');
  embedAppIcon(exe);
  assertPE(exe);
  const native=path.join('resources','app.asar.unpacked',sqliteBinary);
  assertPE(path.join(portable,native));
  const asar=path.join('resources','app.asar');
  const scanner=path.join('resources','win-raw-scanner','RawScannerListener.cs');
  if(!fs.readFileSync(path.join(portable,scanner)).equals(fs.readFileSync(path.join(root,scanner))))
   throw Error('Packaged Raw Input source does not match the build source.');
  const schema=verifyAppArchive(path.join(portable,asar),version);
  fs.writeFileSync(path.join(portable,'使用说明.txt'),`\uFEFFSteamLog ${version} · Windows 10/11 x64\r\n\r\n请完整解压到本机可写的文件夹，双击 SteamLog.exe。\r\n升级前先退出旧版并备份整个 data 文件夹，再把 data 复制到新版程序旁边。\r\n第一次用扫码枪，请到「备份与设置 → 扫码枪设置」完成绑定。\r\n正式营业前，试扫两把枪，确认每次扫码只记一次，并测试日结和 U 盘备份。\r\n查看当前数据及备份位置，请打开「备份与设置」。\r\n`,'utf8');

  const guide=fs.readFileSync(path.join(root,'COUNTER_GUIDE_CN.txt'),'utf8');
  fs.writeFileSync(path.join(portable,'柜台操作速查.txt'),'\uFEFF'+guide.replace(/\r?\n/g,'\r\n'),'utf8');
  const archive=path.join(working,zipName);
  run(path7za,['a','-tzip','-mx=5','-bd',archive,folder],working);
  verifyZip(path7za,working,archive,folder,['SteamLog.exe',asar,native,scanner,'resources/steamlog.png','使用说明.txt','柜台操作速查.txt']);
  const verification=path.join(working,'verification');
  const asarEntry=`${folder}/${asar.replaceAll('\\','/')}`;
  run(path7za,['x','-y','-bd',`-o${verification}`,archive,asarEntry],working);
  if(await sha256(path.join(verification,asarEntry))!==await sha256(path.join(portable,asar)))throw Error('Archive app.asar differs from the verified Windows folder.');
  const checksum=path.join(working,`${zipName}.sha256`);
  fs.writeFileSync(checksum,`${await sha256(archive)}  ${zipName}\n`,'utf8');

  fs.mkdirSync(release,{recursive:true});
  safeOutput(destination);
  fs.rmSync(destination,{recursive:true,force:true});
  fs.renameSync(portable,destination);
  fs.renameSync(archive,path.join(release,zipName));
  fs.renameSync(checksum,path.join(release,`${zipName}.sha256`));
  console.log(`Verified SteamLog ${version}, ledger v${schema}, and Windows AMD64 files.`);
  console.log(`Portable folder: ${destination}\nZIP: ${path.join(release,zipName)}`);
 }finally{
  try{fs.rmSync(working,{recursive:true,force:true,maxRetries:3});}
  catch(error){console.warn(`Could not remove packaging workspace ${working}: ${error.message}`);}
 }
};
module.exports.assertPE=assertPE;
module.exports.safeOutput=safeOutput;
