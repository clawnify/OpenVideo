import { expect, it } from "vitest";
import { moveMain } from "../src/shared/move-main";
import { mergeGuides, placedGuides, type MusicMap } from "../src/shared/music-map";
import { audibleDownbeats } from "../src/shared/downbeats";
import { layOut } from "../src/shared/transition";
import { splitClip } from "../src/shared/split";

it("keeps a pickup and unmeasured beats separate from bar starts", () => {
  const values = new Float32Array(200);
  values[48] = 2; values[123] = 3; values[155] = 2;
  expect(audibleDownbeats(values, [.46, .96, 1.46, 1.96, 2.46])).toEqual([.96,2.46]);
});

it("projects trimmed markers onto frames and draws the strongest at each frame", () => {
  const map: MusicMap = {version:3, timebase:"source_seconds", duration:3, bpm:120, beats:[.5,1,1.5,2], downbeats:[1],
    segments:[{start:0,end:1.51,label:"intro"},{start:1.51,end:3,label:"verse"}], sections:[], cues:[]};
  expect(mergeGuides(placedGuides(map, {startTime:4,trimStart:1,duration:1.5}, 6, 30))).toEqual([
    {time:4,kind:"downbeat"}, {time:4.5,kind:"section"}, {time:5,kind:"beat"}]);
});

it("closes a one-second head gap without changing the source trim or the following clip's start", () => {
  const clips=[{id:"a"},{id:"b",gapBefore:1,trimStart:2},{id:"c"}];
  const layout=(gaps:(number|undefined)[]) => layOut([4,4,4], [], 30, gaps).placed;
  const before=layout(clips.map(c=>c.gapBefore));
  const result=moveMain(clips,before,1,4.04,30,.1);
  expect(result.index).toBe(1);
  expect(result.clips).toEqual([{id:"a"},{id:"b",trimStart:2},{id:"c",gapBefore:1}]);
  expect(layout(result.clips.map(c=>c.gapBefore))[2].start).toBe(before[2].start);
  expect(splitClip(clips[1],1,4,"split")?.[1]).not.toHaveProperty("gapBefore");
});

it("retains a partial gap, permits a trailing placement and reorders occupied clips",()=>{
  const clips=[{id:"a"},{id:"b",gapBefore:1},{id:"c"}];
  const positions=layOut([2,2,2],[],30,[0,1,0]).placed;
  expect(moveMain(clips,positions,1,2.5,30,.05).clips.map(c=>c.gapBefore)).toEqual([undefined,.5,.5]);
  expect(moveMain(clips,positions,1,8,30,.05).clips.map(c=>c.id)).toEqual(["a","c","b"]);
  expect(moveMain(clips,positions,2,0,30,.05).clips.map(c=>c.id)).toEqual(["c","a","b"]);
});
