import { useEffect, useMemo, useRef, useState } from "react";
import { musicFor } from "./music-analysis";
import type { Asset, Edl } from "./edit";
import type { MusicMap } from "../shared/music-map";

export function useSoundtrack(audio: Edl["audio"], assets: Asset[]) {
  const sources = useMemo(() => {
    const heard = new Set(audio?.filter(t => !t.muted).flatMap(t => t.elements.filter(c => c.volume !== 0).map(c => c.src)));
    return assets.filter(a => heard.has("asset:" + a.id) && a.content_type.startsWith("audio/") && !a.media_uid);
  }, [audio, assets]);
  // Moving a clip, changing its volume or changing selection does not restart inference.
  const key = JSON.stringify(sources.map(a => [a.id, a.duration, a.size]));
  const [maps, setMaps] = useState<Record<string, MusicMap>>({});
  const attempted = useRef(new Set<string>());
  useEffect(() => {
    let active = true;
    const entries = JSON.parse(key) as [string, number | null, number][];
    const current = new Set(entries.map(([id]) => id));
    for (const id of attempted.current) if (!current.has(id)) attempted.current.delete(id);
    void (async () => {
      for (const [id, length, size] of entries) {
        if (!active) return;
        if (attempted.current.has(id)) continue;
        try {
          const map = await musicFor(id, length, size);
          if (active) setMaps(prev => ({ ...prev, ["asset:" + id]: map }));
        } catch { /* The edit remains usable when a recording or its model is unavailable. */ }
        if (active) attempted.current.add(id);
      }
    })();
    return () => { active = false; };
  }, [key]);
  // An immediate edit request joins in-flight work, including on a just-added recording.
  const prepare = async () => {
    for (const asset of sources) {
      if (!maps["asset:" + asset.id]) await musicFor(asset.id, asset.duration, asset.size).catch(() => undefined);
    }
  };
  return { maps, sources, prepare };
}
