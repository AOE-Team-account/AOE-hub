import { makeTexture } from "./garden-lighting.js?v=garden-finish-weather";

const vertex = `
  attribute vec2 corner;
  varying vec2 screenPoint;
  void main() {
    screenPoint = corner;
    gl_Position = vec4(corner, .999, 1.0);
  }
`;

const fragment = `
  precision mediump float;
  varying vec2 screenPoint;
  uniform vec3 eye, right, up, backward;
  uniform vec2 lens;
  uniform vec4 seasons, weather;
  uniform float time;
  uniform sampler2D newLeaves, meadow, fallenLeaves, snowForest;

  vec2 forestUV(vec3 ray, float distance, float scale, float inset) {
    vec3 samplePoint = eye + ray * distance;
    // Mirror instead of clamping at the picture's edges: clamping stretched the edge
    // pixels into a smeared, blurry band (most visible on the winter picture behind the
    // title at the first stop, where the view looks past the left edge of the picture).
    vec2 uv = vec2(.50 + samplePoint.x * scale + samplePoint.z * .00073,
      inset - (samplePoint.y - 2.0) * scale * 1.32);
    uv = 1.0 - abs(1.0 - mod(uv, 2.0));
    return clamp(uv, vec2(.002), vec2(.998));
  }

  void main() {
    vec3 ray = normalize(-backward + right * screenPoint.x / lens.x + up * screenPoint.y / lens.y);
    float horizon = smoothstep(-.42,.25,ray.y);
    vec2 uv = forestUV(ray, 48.0, .012, .48);
    vec2 farUV = forestUV(ray,72.0,.0077,.46);
    uv = mix(uv,farUV,horizon*.70);
    vec3 spring = texture2D(newLeaves,uv).rgb;
    vec3 summer = texture2D(meadow,uv).rgb;
    vec3 autumn = texture2D(fallenLeaves,uv).rgb;
    vec3 winter = texture2D(snowForest,uv).rgb;
    float snowOnForest = clamp(seasons.w + weather.z*.61,0.0,1.0);
    vec3 color = spring*seasons.x + summer*seasons.y + autumn*seasons.z;
    color = mix(color/max(.001,1.0-seasons.w),winter,snowOnForest);
    float shade = dot(color, vec3(.24,.63,.13));
    float cloud = clamp(weather.x*.42 + weather.y*.35 + weather.w*.16,0.0,.92);
    vec3 cloudColor = mix(vec3(.45,.51,.47), vec3(.48,.55,.61),max(seasons.w,weather.y));
    color = mix(color,shade * vec3(.78,.86,.91),cloud*.60) * (1.0-cloud*.34);
    float haze = .08 + weather.w*.58 + weather.y*.19 + weather.z*.13;
    float movingMist = .5 + .5*sin(ray.x*8.8 + ray.y*4.0 + eye.z*.048 + time*.17)
      * cos(ray.y*13.4 + ray.x*2.6 - time*.088);
    float lowCloud = exp(-pow((ray.y + .08 + movingMist*.056)*2.27,2.0));
    color = mix(color,cloudColor,haze*(.15+.85*lowCloud));
    gl_FragColor = vec4(color, 1.0);
  }
`;

export function createGardenBackdrop(gl, makeProgram, invalidate) {
  const program = makeProgram(gl, vertex, fragment);
  const corners = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, corners);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,1,-1,-1,1,1,1]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, "corner");
  const names = ["eye","right","up","backward","lens","seasons","weather","time","newLeaves","meadow","fallenLeaves","snowForest"];
  const uniforms = Object.fromEntries(names.map(name => [name, gl.getUniformLocation(program,name)]));
  const loaded = [false,false,false,false];
  const sources = ["woodland-depth.webp","woodland-summer.webp","woodland-autumn.webp","woodland-winter.webp"];
  const fills = [[100,117,84,255],[110,129,94,255],[140,118,82,255],[113,132,145,255]];
  const textures = sources.map((name,index) => makeTexture(gl,"assets/"+name,fills[index],() => {
    loaded[index] = true;
    invalidate();
  }));

  return {
    draw(camera, time, seasons, weather) {
      const available = loaded.findIndex(Boolean);
      if (available < 0) return;
      gl.useProgram(program);
      gl.disable(gl.DEPTH_TEST);
      gl.bindBuffer(gl.ARRAY_BUFFER,corners);
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
      gl.uniform3fv(uniforms.eye,camera.position);
      gl.uniform3fv(uniforms.right,camera.right);
      gl.uniform3fv(uniforms.up,camera.up);
      gl.uniform3fv(uniforms.backward,camera.backward);
      gl.uniform2f(uniforms.lens,camera.projection[0],camera.projection[5]);
      gl.uniform4fv(uniforms.seasons,seasons);
      gl.uniform4fv(uniforms.weather,weather);
      gl.uniform1f(uniforms.time,time);
      for (const [index,name] of names.slice(-4).entries()) {
        gl.activeTexture(gl.TEXTURE0+index);
        gl.bindTexture(gl.TEXTURE_2D,textures[loaded[index] ? index : available]);
        gl.uniform1i(uniforms[name],index);
      }
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      gl.disableVertexAttribArray(position);
      gl.enable(gl.DEPTH_TEST);
    }
  };
}
