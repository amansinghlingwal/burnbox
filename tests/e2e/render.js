// Which WebGL renderer is this test browser using? Frame-time assertions only
// mean something on a real GPU; the bundled headless Chromium renders in
// software (SwiftShader).

/** @returns {Promise<{renderer: string, software: boolean}>} */
export async function webglRenderer(page) {
  const renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return 'none';
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return String(name);
  });
  return { renderer, software: /swiftshader|llvmpipe|software|basic render/i.test(renderer) || renderer === 'none' };
}
