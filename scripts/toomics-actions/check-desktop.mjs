// Node 24+, Docker Desktop. Prepare dependencies before selecting the local dump.
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync,readdirSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline/promises'
const root='https://raw.githubusercontent.com/davisinho456799-svg/Bot-principal-/e57aa4272ef3bac6159bc932cf0b63a9e481c823/'
const image='postgres:17-alpine'
const files=[
 ['scripts/toomics-actions/validate-backup.mjs','05a59859db1c829a88970d3d6d3a5236178857e2ca1b2846e8907a2eaf906201'],
 ['docs/toomics-deliveries.proposal.sql','9da37e2d2c4dc563b3988a5d742a1ed9ae0f2d63ff407ebf42dee6e98442376a']
]
function docker(...args){
 return spawnSync('docker',args,{encoding:'utf8',timeout:240000,windowsHide:true})
}
async function run(dir){
 const target=docker('context','inspect','--format','{{.Endpoints.docker.Host}}').stdout?.trim()
 if(process.env.DOCKER_HOST||!target||!/^(npipe:\/\/|unix:\/\/)/.test(target)||docker('info','--format','{{.OSType}}').stdout?.trim()!=='linux')
   return 'Abra o Docker Desktop local em modo Linux e tente novamente.'
 const paths=[]
 for(const [path,hash] of files){
   const res=await fetch(root+path,{redirect:'error',signal:AbortSignal.timeout(20000)})
   if(!res.ok)return 'Download do validador indisponível.'
   const bytes=Buffer.from(await res.arrayBuffer())
   if(createHash('sha256').update(bytes).digest('hex')!==hash)return 'Integridade do validador não confirmada.'
   const local=join(dir,path.split('/').pop())
   writeFileSync(local,bytes,{flag:'wx',mode:0o600})
   paths.push(local)
 }
 if(docker('image','inspect',image,'--format','{{.Id}}').status!==0){
   console.log('Preparando a imagem oficial do PostgreSQL 17...')
   if(docker('pull',image).status!==0)return 'Falha no download do PostgreSQL 17.'
 }
 console.log('Preparação concluída. Escolha apenas um backup confiável da Discloud.')
 const folder=process.argv[2]??join(homedir(),'Downloads')
 const names=readdirSync(folder,{withFileTypes:true}).filter(e=>e.isFile()&&e.name.endsWith('.sql.gz')).map(e=>e.name).sort()
 if(!names.length)return 'Nenhum .sql.gz na pasta indicada. Copie o arquivo sem descompactar.'
 names.forEach((name,i)=>console.log(i+1,JSON.stringify(name)))
 const prompt=createInterface({input:process.stdin,output:process.stdout})
 let choice
 try{choice=(await prompt.question('Número do arquivo (Enter cancela): ')).trim()}finally{prompt.close()}
 if(!/^[1-9][0-9]*$/.test(choice)||!names[Number(choice)-1])return 'Cancelado sem restauração.'
 const result=spawnSync(process.execPath,[paths[0],join(folder,names[Number(choice)-1]),paths[1]],{stdio:'inherit'})
 return result.status===0?null:'Validação não concluída.'
}
const temp=mkdtempSync(join(tmpdir(),'toomics-check-'))
try{
 const error=await run(temp)
 if(error){console.error(error);process.exitCode=1}
}catch{console.error('Verifique a conexão na preparação e o acesso à pasta local.');process.exitCode=1}
finally{rmSync(temp,{recursive:true,force:true})}
