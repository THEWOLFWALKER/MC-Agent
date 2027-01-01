import { describe,expect,it } from 'vitest';
import { buildServeStartupDocument, runServe } from '../../src/cli/main.js';

describe('fixed goal is a distinct managed capability',()=>{
  const profile='minecraft-26.1-candidate';
  const startup={url:'http://127.0.0.1:31000',db:'/synthetic',profile,pairing:true,playerCommission:true,fixed:true as const,config:{path:'/fixture',profile,allowModelNetwork:false}};
  it('never places a model identity or disclosure on fixed startup',()=>{
    const document=JSON.parse(buildServeStartupDocument(startup,{isTty:false}));
    expect(document.playerCommission).toEqual({fixed:true});
    expect(document.provider).toEqual({configured:false,networkEnabled:false,transport:'unavailable'});
    expect(JSON.stringify(document)).not.toMatch(/deepseek|laneai|openai|disclosure/);
  });
  it.each([{playerCommission:false},{playerReadonly:true},{playerInventory:true},{config:{...startup.config,allowModelNetwork:true}}])('rejects incompatible startup %j',extra=>{
    expect(()=>buildServeStartupDocument({...startup,...extra},{isTty:false})).toThrow();
  });
  it('cannot be initiated via raw serve options or a non-worker invocation',async()=>{
    const rogue={fixed:true};
    await expect(runServe({...rogue,playerCommission:false,profile:'invalid-never-connect',db:':memory:',host:'invalid',pairing:false,provider:'invalid'})).rejects.toThrow('player-commission-configuration-invalid');
    const setup={fixed:true as const, inventory:false,ready(){throw Error();}};
    await expect(runServe({playerCommission:true,initPlayerCommission:true},setup)).rejects.toThrow('player-commission-configuration-invalid');
  });
});
