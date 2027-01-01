import type { Server } from 'node:http';

// Observe the receiver, not the lifetime of fetch. Never store headers or payloads.
export function observePosts(server: Server) {
  const rows:{post:boolean;fixtureAuth:boolean;ended:boolean;nonempty:boolean}[]=[];
  server.prependListener('request', req => {
    const row={post:req.method==='POST',fixtureAuth:req.headers.authorization==='Bearer fixture-only',ended:false,nonempty:false};
    rows.push(row);
    req.on('data',(part:Buffer)=>{if(part.length) row.nonempty=true;});
    req.once('end',()=>{row.ended=true;});
  });
  return async () => {
    await new Promise(resolve=>setTimeout(resolve,250));
    return rows.map(row=>({...row}));
  };
}

export const expectedPost={post:true,fixtureAuth:true,ended:true,nonempty:true};
