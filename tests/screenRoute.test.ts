import { describe, expect, it } from 'vitest';
import { isScreenTransceiver } from '../src/webrtc/mesh';

describe('screen share routing', () => {
  it('does not treat the only video transceiver as a screen when no camera exists unless it was announced', () => {
    const onlyVideo = { mid: '1' } as RTCRtpTransceiver;
    expect(isScreenTransceiver(onlyVideo, null, [onlyVideo])).toBe(false);
  });
});
