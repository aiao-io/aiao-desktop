import { startLoopback } from '../gateway/src/core/loopback.mjs';
import { createScreenShare } from '../gateway/src/core/screen-share.mjs';
import { fakeScreenHost } from '../gateway/test/support/screen-host.mjs';

/** 320×240 的 H.264 关键帧，左红右蓝；由 Mica 的编码器（native/screen/Encoder.swift）生成。 */
const PICTURE = Buffer.from(
  'AAAAASdkABWsExQQBQfpuAgICDwgEIQgAAAAASjuPLAAAAABJbgAIAAh3834HueIqyAno+5gy4a0vsT6oThfXe5+KzcC/KMzCiThEbQ1wHr0o5sMAeTHYAAzjFyhomPER8wjuCAHuAC95stZgqEiaLd+6iRNdcSQOXJqjw==',
  'base64'
);
const APP = 'com.apple.TextEdit';

/**
 * 给引擎自检用的真实网关（ADESK-US-231）：配对、换票据和画面通道都是产品代码，只有采集端是替身。
 * 安装包里的页面连得上它，才说明网关接受安装版的来源，安装版的安全策略和系统也放行。
 * `desktop` 是本人在 Mica 里允许的网页桌面；Mac 安装版不用写在里面。
 */
export async function startCheckGateway(desktop = 'https://desktop.aiao.io') {
  const host = fakeScreenHost();
  const share = createScreenShare({
    ...host,
    capture(target, sink) {
      const capture = host.capture(target, sink);
      setImmediate(() => {
        sink.status('live');
        host.captures.at(-1).frame(PICTURE, true, 320, 240);
      });
      return capture;
    }
  });
  const gateway = await startLoopback(desktop, { cwd: '.', env: {}, screen: share });
  await share.enable({ apps: [APP] });
  return { address: `${gateway.url}#${gateway.issue()}`, close: gateway.close };
}
