import {afterEach,it,expect,vi} from "vitest";
import sharp from "sharp";
import type {ChatInputCommandInteraction} from "discord.js";
import {episodes,previewThumbnails} from "./aidoku-preview";
vi.mock("../lib/monitor-dependencies",()=>({loadMonitorDependency: async()=>({default:sharp})}));
const row = {episodeNo:2,thumbnail:"/a.jpg"};
const list = (...episodeList: unknown[])=>({result:{episodeList}});
afterEach(()=>vi.unstubAllGlobals());
it("orders, normalizes and deduplicates episodes",()=>{
  expect(episodes(list(row,row,{...row,episodeNo:1.5})).map(c=>c.number)).toEqual(["1.5","2"]);
  expect(()=>episodes(list(row,{...row,thumbnail:"/b.jpg"}))).toThrow();
});
for(const thumbnail of ["//example.com/a.jpg","https://www.toomics.com/a.jpg","/a.jpg?token=secret","https://webtoon-phinf.pstatic.net.fake/a.jpg"])
  it("rejects non-public path "+thumbnail,()=>expect(()=>episodes(list({...row,thumbnail}))).toThrow());
for(const mode of ["image","json","denied","403"]){
  it("private preview "+mode,async()=>{
    const editReply=vi.fn();
    const png=await sharp({create:{width:40,height:20,channels:3,background:"red"}}).png().toBuffer();
    const json=mode!=="image";
    const request=vi.fn(async(url:string)=>url.endsWith(".json")?
      Response.json(list(row,{episodeNo:3,thumbnail:"/b.jpg"})):
      new Response(new Uint8Array(png),{headers:{"content-type":"image/png"},status:mode==="403"?403:200}));
    vi.stubGlobal("fetch",request);
    const name=json?"a.json":"a.png";
    await previewThumbnails({editReply,guildId:"test",memberPermissions:{has:()=>mode!=="denied"},
      appPermissions:{has:()=>true},options:{getString:()=>"Teste",getNumber:()=>json?null:2,
      getAttachment:()=>({name,url:"https://cdn.discordapp.com/attachments/1/2/"+name})}} as unknown as ChatInputCommandInteraction);
    expect(request).toHaveBeenCalledTimes(mode==="denied"?0:mode==="403"?2:json?3:1);
    expect(editReply).toHaveBeenCalledOnce();
    const files=editReply.mock.calls[0][0].files;
    if(mode==="image"||mode==="json")expect((await sharp(files[0].attachment).metadata()).height).toBe(json?372:224);
    else expect(files).toHaveLength(0);
  });
}
