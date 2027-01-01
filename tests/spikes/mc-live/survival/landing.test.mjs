import {it,expect} from 'vitest';
import {joinReadiness} from '../face.mjs';
import {authorizePose,flightWindow,passive} from './landing.mjs';
const flags={identified:true,spawned:true,positioned:true,inventory:true,clock:true};
const join=joinReadiness();join.receive('play','difficulty',{difficulty:'normal'});
const airborne=join.report({...flags,grounded:false},'normal');
const route={origin:[3,10,5],stand:[3,11,6]};
it('requires a reserved ascending edge and bounded airtime, not a generic walk exemption',()=>{
  const flight=flightWindow();expect(authorizePose(airborne,flight,route)).toBe(false);
  flight.open(route,1000);
  expect(authorizePose(airborne,flight,route,1200)).toBe(true);
  expect(authorizePose(airborne,flight,{...route,stand:[3,10,6]},1200)).toBe(false);
  expect(authorizePose(airborne,flight,route,1800)).toBe(false);
  for(const key of [...Object.keys(flags),'difficultyOK'])expect(authorizePose({...airborne,[key]:false},flight,route,1200)).toBe(false);
  flight.close();expect(authorizePose(airborne,flight,route,1300)).toBe(false);expect(()=>flight.open(route,1400)).toThrow();
});
it('requires at least 20 continuously stationary passive samples and rejects control or damage',()=>{
  const ticks=Array.from({length:21},(_,i)=>({ms:50*(i+1),grounded:true,speed:0,distance:0,clear:true,health:20}));
  expect(passive(ticks,1050)).toBe(true);expect(passive(ticks.slice(0,19),950)).toBe(false);
  for(const change of [{clear:false},{health:19},{distance:.06},{grounded:false},{ms:820}]){
    const v=structuredClone(ticks);Object.assign(v[5],change);expect(passive(v,1050)).toBe(false);
  }
});
