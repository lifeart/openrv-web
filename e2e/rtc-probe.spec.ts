import { test } from '@playwright/test';

// Temporary: does a data channel between two pages open on this runner at all?
for (const permissions of [[], ['microphone']]) {
  test(`RTC-PROBE permissions=[${permissions}]`, async ({ browser }) => {
    const context = await browser.newContext({ permissions });
    const [a, b] = [await context.newPage(), await context.newPage()];
    for (const p of [a, b]) {
      await p.goto('http://localhost:5173/');
      await p.evaluate(() => {
        const w = window as any;
        w.pc = new RTCPeerConnection();
        w.gathered = new Promise<void>((done) => {
          w.pc.onicegatheringstatechange = () => w.pc.iceGatheringState === 'complete' && done();
        });
        w.pc.ondatachannel = (e: any) => (w.ch = e.channel);
      });
    }
    const offer = await a.evaluate(async () => {
      const w = window as any;
      w.ch = w.pc.createDataChannel('x');
      await w.pc.setLocalDescription(await w.pc.createOffer());
      await w.gathered;
      return w.pc.localDescription.sdp;
    });
    const answer = await b.evaluate(async (sdp) => {
      const w = window as any;
      await w.pc.setRemoteDescription({ type: 'offer', sdp });
      await w.pc.setLocalDescription(await w.pc.createAnswer());
      await w.gathered;
      return w.pc.localDescription.sdp;
    }, offer);
    await a.evaluate((sdp) => (window as any).pc.setRemoteDescription({ type: 'answer', sdp }), answer);
    for (let s = 0; s < 20; s += 4) {
      await a.waitForTimeout(4000);
      for (const [n, p] of [['a', a], ['b', b]] as const) {
        const st = await p.evaluate(() => {
          const w = window as any;
          return [w.pc.iceConnectionState, w.pc.connectionState, w.ch?.readyState].join(' ');
        });
        console.log(`RTC-PROBE [${permissions}] ${s + 4}s ${n}: ${st}`);
      }
    }
    for (const line of `${offer}\n${answer}`.split('\n'))
      if (line.startsWith('a=candidate')) console.log('RTC-PROBE', `[${permissions}]`, line.trim());
    await context.close();
  });
}
