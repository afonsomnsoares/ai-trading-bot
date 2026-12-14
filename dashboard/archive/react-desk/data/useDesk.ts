import { useCallback, useEffect, useRef, useState } from 'react';
import type { ControlAction, DeskSnapshot } from '../types';
import { fetchDesk, postControl } from './client';
import { applySampleControl, emptyDesk, sampleDesk } from './sample';

export type DeskFeed = 'sample' | 'wired' | 'offline';

function bootedDesk(): DeskSnapshot | null {
  const boot = (window as Window & { __DESK__?: DeskSnapshot | null }).__DESK__;
  if (!boot || boot.mode !== 'paper' && boot.mode !== 'live') return null;
  return boot;
}

export function useDesk() {
  const forceSample = new URLSearchParams(window.location.search).get('sample') === '1';
  const boot = forceSample ? null : bootedDesk();
  const [snapshot, setSnapshot] = useState<DeskSnapshot>(() => boot ?? (forceSample ? sampleDesk(Date.now()) : emptyDesk()));
  const [attached, setAttached] = useState(boot !== null);
  const [notice, setNotice] = useState<string | null>(forceSample || boot ? null : 'Connecting to the paper desk…');
  const attachedRef = useRef(boot !== null);
  const sampleRef = useRef(forceSample);

  useEffect(() => {
    sampleRef.current = forceSample;
    if (forceSample) {
      setSnapshot(sampleDesk(Date.now()));
      setNotice(null);
      return;
    }

    let stop = false;
    let source: EventSource | null = null;
    let poll: ReturnType<typeof setTimeout> | undefined;
    let opened = false;

    const apply = (next: DeskSnapshot) => {
      attachedRef.current = true;
      setAttached(true);
      setSnapshot(next);
      setNotice(null);
    };

    const fail = (lost: boolean) => {
      attachedRef.current = false;
      setAttached(false);
      setNotice(
        lost
          ? 'Lost the desk feed. The last book is still on screen.'
          : 'Paper desk is not reachable. In another terminal run npm run status.',
      );
    };

    const startPoll = () => {
      const tick = async () => {
        try {
          const next = await fetchDesk();
          if (stop) return;
          apply(next);
        } catch {
          if (!stop) fail(attachedRef.current);
        }
        if (!stop) poll = setTimeout(tick, attachedRef.current ? 2000 : 5000);
      };
      void tick();
    };

    let giveUp = 0;
    const openStream = () => {
      if (stop) return;
      source = new EventSource('/api/events');
      giveUp = window.setTimeout(() => {
        if (opened || stop) return;
        source?.close();
        source = null;
        startPoll();
      }, 2500);
      source.onopen = () => {
        opened = true;
        window.clearTimeout(giveUp);
      };
      source.onmessage = (event) => {
        if (stop) return;
        try {
          apply(JSON.parse(event.data) as DeskSnapshot);
        } catch {
          setNotice('The desk sent a snapshot this page could not read.');
        }
      };
      source.onerror = () => {
        if (stop || !opened || source?.readyState !== EventSource.CLOSED) return;
        source = null;
        fail(attachedRef.current);
        startPoll();
      };
    };

    void fetchDesk()
      .then((next) => {
        if (!stop) apply(next);
      })
      .catch(() => {
        if (!stop && !attachedRef.current) fail(false);
      })
      .finally(() => {
        if (!stop) openStream();
      });

    return () => {
      stop = true;
      window.clearTimeout(giveUp);
      source?.close();
      if (poll) clearTimeout(poll);
    };
  }, [forceSample]);

  const control = useCallback(async (action: ControlAction) => {
    if (sampleRef.current) {
      setSnapshot((current) => applySampleControl(current, action));
      setNotice(null);
      return;
    }
    if (!attachedRef.current) {
      setNotice('Start the status process before using these controls.');
      return;
    }
    try {
      const next = await postControl(action);
      setSnapshot(next);
      setNotice(null);
    } catch {
      setNotice('The desk did not accept that.');
    }
  }, []);

  const feed: DeskFeed = forceSample ? 'sample' : attached ? 'wired' : 'offline';
  return { snapshot, attached: forceSample ? false : attached, notice, control, sample: forceSample, feed };
}
