'use strict';
// Only predefined presets may change UE launch arguments.
const modes = Object.freeze({
  smooth: { width: 1920, height: 1080, scale: 76, fps: 100, mbps: 32 },
  detail: { width: 2560, height: 1440, scale: 72, fps: 72, mbps: 46 },
  remote: { width: 1920, height: 1080, scale: 82, fps: 60, mbps: 13 },
});
function selectMode(name) {
  return Object.hasOwn(modes, name) ? name : 'smooth';
}
function streamArgs(mode) {
  const { width, height, scale, fps, mbps } = modes[selectMode(mode)];
  return [
    '-ResX=' + width,
    '-ResY=' + height,
    '-PixelStreamingUseMediaCapture=false',
    '-PixelStreamingWebRTCFps=' + fps,
    '-PixelStreamingWebRTCStartBitrate=' + Math.round(mbps * 750000),
    '-PixelStreamingWebRTCMaxBitrate=' + mbps * 1000000,
    '-PixelStreamingWebRTCMinBitrate=' + Math.floor(mbps * 0.4) * 1000000,
    '-PixelStreamingEncoderH264Profile=HIGH',
    '-PixelStreamingEncoderKeyframeInterval=' + fps * 2,
    '-ini:Engine:[DevOptions.Shaders]:bAllowAsynchronousShaderCompiling=False,[HTTP]:HttpProxyAddress=,[SystemSettings]:r.ScreenPercentage=' +
      scale +
      ',[SystemSettings]:r.Tonemapper.Sharpen=0.55,[SystemSettings]:r.MaxAnisotropy=16' +
      (mode === 'detail' ? ',[SystemSettings]:r.Shadow.Virtual.ResolutionLodBiasLocal=1.85' : ''),
    '-ExecCmds=Editor.AsyncAssetCompilationFinishAll,t.MaxFPS ' + fps,
  ];
}
module.exports = { selectMode, streamArgs };
