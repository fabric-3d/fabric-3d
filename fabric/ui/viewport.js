(() => {
  window.fabricPanDelta = (event, height) => {
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
    // Chromium on Windows reports a Shift+wheel as horizontal scrolling. There, Shift+Alt
    // pans vertically so both axes stay reachable with a mouse wheel.
    if (event.altKey && event.shiftKey && !event.deltaY && event.deltaX
      && navigator.userAgent.includes('Windows')) return [0,event.deltaX*scale];
    if (event.altKey && !event.deltaX) return [event.deltaY*scale,0];
    return [event.deltaX*scale,event.deltaY*scale];
  };

  // A trackpad pinch zooms. Chromium and WebView2 send it as Ctrl+wheel, which OrbitControls
  // already zooms on; WebKit on macOS may send gesture events instead, whose `scale` runs from 1
  // over the whole pinch. Each step calls `zoom` with the ratio since the last (above 1 is in),
  // and the page itself never zooms. While a gesture runs its Ctrl+wheel twins are dropped, so
  // one pinch never zooms twice. Windows and Linux send no gesture events: nothing changes there.
  window.fabricPinch = (canvas, zoom) => {
    let last = 0;
    // On the window while capturing, so it runs before the controls' own listener on the canvas;
    // it is there only during a gesture, so other systems never get a blocking wheel listener.
    const root = canvas.ownerDocument?.defaultView ?? window;
    const twin = event => {
      if (!last || !event.ctrlKey || event.target !== canvas) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const options = {capture: true, passive: false};
    canvas.addEventListener('gesturestart', event => {
      event.preventDefault();
      if (!last) root.addEventListener('wheel', twin, options);
      last = event.scale > 0 ? event.scale : 1;
    });
    canvas.addEventListener('gesturechange', event => {
      event.preventDefault();
      if (!last || !(event.scale > 0)) return;
      const ratio = event.scale / last;
      last = event.scale;
      if (ratio !== 1 && Number.isFinite(ratio)) zoom(ratio);
    });
    canvas.addEventListener('gestureend', event => {
      event.preventDefault();
      last = 0;
      root.removeEventListener('wheel', twin, options);
    });
  };

  // Screen-space camera and picking stay in app.js. The GPU handles depth and shading.
  window.fabricViewport = canvas => {
    const gl = canvas.getContext('webgl', { antialias: true, alpha: true });
    if (!gl) return null;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, `
        attribute vec3 position;
        attribute vec3 normal;
        attribute vec3 material;
        varying vec3 vNormal;
        varying vec3 vMaterial;
        void main() {
          gl_Position = vec4(position, 1.0);
          vNormal = normal;
          vMaterial = material;
        }`],
      [gl.FRAGMENT_SHADER, `
        precision mediump float;
        uniform int shadingMode;
        uniform float exposure;
        uniform vec3 tint;
        uniform vec3 keyDirection;
        uniform vec3 keyColor;
        uniform vec3 lightLevels;
        varying vec3 vNormal;
        varying vec3 vMaterial;
        void main() {
          if (shadingMode == 1) { gl_FragColor = vec4(vMaterial * tint * exposure, 1.0); return; }
          vec3 n = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);
          vec3 light = normalize(keyDirection);
          float key = max(0.0, dot(n, light));
          float fill = max(0.0, dot(n, normalize(vec3(0.8, 0.1, 0.4))));
          float highlight = pow(max(0.0, dot(n, normalize(light + vec3(0,0,1)))), 38.0);
          vec3 color = vMaterial * (0.37 * lightLevels.y + 0.53 * key * keyColor * lightLevels.x + 0.16 * fill * lightLevels.z) + 0.13 * highlight * keyColor * lightLevels.x;
          if (shadingMode == 2) color = vMaterial * (key > .65 ? 1.0 : key > .25 ? .66 : .32) * keyColor;
          if (shadingMode == 3) color = vec3(.72,.49,.36) * (.42 + .55 * key);
          color *= tint * exposure;
          gl_FragColor = vec4(pow(clamp(color, 0.0, 1.0), vec3(0.82)), 1.0);
        }`]
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return null;
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    const mode = gl.getUniformLocation(program, "shadingMode");
    const exposure = gl.getUniformLocation(program, "exposure");
    const tint = gl.getUniformLocation(program, "tint");
    const direction = gl.getUniformLocation(program, "keyDirection");
    const keyColor = gl.getUniformLocation(program, "keyColor");
    const levels = gl.getUniformLocation(program, "lightLevels");
    const rgb = color => [1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    ['position', 'normal', 'material'].forEach((name, index) => {
      const location = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 36, index * 12);
    });
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
    return {
      draw(vertices, width, height, look) {
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
          gl.viewport(0, 0, width, height);
        }
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        if (!vertices.length) {
          gl.bufferData(gl.ARRAY_BUFFER, 0, gl.DYNAMIC_DRAW);
          return;
        }
        gl.uniform1i(mode, ({unlit:1,toon:2,clay:3})[look?.style]??0);
        const {style,lighting,intensity}=look;
        gl.uniform1f(exposure, 2**look.exposure*(style==='unlit'?1:intensity));
        gl.uniform3f(tint,...rgb(look.tint??'#ffffff'));
        gl.uniform3f(direction,...lighting.key);
        gl.uniform3f(keyColor,...rgb(lighting.color));
        gl.uniform3f(levels,lighting.power/1.35,lighting.fill/.5,lighting.environment);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 9);
      }
    };
  };
})();
