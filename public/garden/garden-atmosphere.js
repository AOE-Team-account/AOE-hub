const quadVertex = `
  attribute vec2 corner;
  uniform mat4 view;
  uniform mat4 projection;
  uniform vec3 arch;
  varying vec2 uv;
  void main() {
    uv = corner;
    vec3 world = arch + vec3(corner.x * 1.25, corner.y * 1.54, 0.0);
    gl_Position = projection * view * vec4(world, 1.0);
  }
`;

const quadFragment = `
  precision mediump float;
  uniform float time;
  uniform float gate;
  uniform float aperture;
  varying vec2 uv;
  void main() {
    vec2 opening = uv / max(.07, aperture);
    float angle = atan(opening.y, opening.x);
    float radius = length(vec2(opening.x, opening.y + .08));
    float wave = .02 * sin(angle * 9.0 - time * 1.1) + .016 * sin(angle * 16.0 + time * .8);
    float rim = exp(-abs(radius - .87 + wave) * 38.0);
    float threads = exp(-abs(radius - .74 + wave * 2.0) * 25.0);
    float veil = (1.0 - smoothstep(.15, 1.02, radius)) * (.23 + .08 * sin(opening.x * 9.0 + opening.y * 7.0 + time * .65));
    float halo = exp(-abs(radius - .84) * 8.0) * .12;
    float shimmer = .62 + .38 * sin(angle * 5.0 + time * .82 + radius * 22.0);
    vec3 gold = mix(vec3(.65, .76, .47), vec3(1.0, .90, .60), clamp(rim + threads * .36, 0.0, 1.0));
    float alpha = (rim * .36 * shimmer + threads * .12 * shimmer + veil * .53 + halo) * gate * smoothstep(-1.00, -.88, uv.y);
    gl_FragColor = vec4(gold, min(alpha, .83));
  }
`;

const dustVertex = `
  attribute vec4 speck;
  uniform mat4 view;
  uniform mat4 projection;
  uniform vec3 arch;
  uniform vec3 focus;
  uniform float time;
  uniform float gate;
  uniform float aperture;
  uniform float burst;
  uniform float pixelRatio;
  uniform vec4 seasons;
  uniform vec4 weather;
  varying float light;
  varying float warm;
  varying vec2 leafAngle;
  varying float effect;
  void main() {
    float a = speck.x * 6.28318;
    float b = speck.y;
    float c = speck.z;
    vec3 world;
    effect = 0.0;
    leafAngle = vec2(1.0, 0.0);
    if (speck.w < .5) {
      float spin = a + time * (.22 + b * .29);
      float orbit = (.58 + .48 * b) * aperture;
      world = arch + vec3(cos(spin) * orbit * 1.24, sin(spin) * orbit * 1.43, (c - .5) * .9);
      light = gate * (.15 + .38 * sin(spin * 2.0 + c * 15.0) * sin(spin * 2.0 + c * 15.0));
      warm = .8;
    } else if (speck.w < 1.5) {
      float phase = a + time * (.35 + c * .11);
      float side = speck.x < .5 ? -1.0 : 1.0;
      float depth = b * 110.0 - 3.0;
      float path = 1.65 * sin(depth * .24) - .8 * sin(depth * .47);
      world = vec3(path + side * (1.35 + c * 5.0) + .18 * cos(phase), .28 + c * 2.2 + .24 * sin(phase), 4.0 - depth + .35 * sin(phase));
      light = (.22 + .31 * sin(phase + b * 33.0) * sin(phase + b * 33.0)) * (1.0 - .85 * seasons.w);
      warm = .54 + .46 * c;
    } else if (speck.w < 2.5) {
      float grow = .3 + (1.0 - burst) * 1.1;
      world = focus + grow * vec3(cos(a) * (.35 + b), sin(a) * (.3 + c), (c - .5) * 1.4);
      light = burst * .9;
      warm = .7 + c * .3;
    } else {
      effect = speck.w - 2.0;
      float phase = a + time * (.65 + c * .46);
      float depth = b * 107.0 - 2.0;
      float path = 1.65 * sin(depth * .24) - .8 * sin(depth * .47);
      float speed = effect < 2.5 ? .10 : effect < 3.5 ? .16 : 2.3;
      float fall = fract(c + time * speed * (.67 + speck.x * .63));
      float spread = effect < 2.5 ? 4.6 : 7.2;
      float flutter = effect < 3.5 ? .46 * sin(phase) + .21 * sin(2.7 * phase) : fall * .86;
      float ceiling = effect > 3.5 ? 6.0 : 4.4;
      world = vec3(path + (speck.x - .5) * spread + flutter, ceiling * (1.0 - fall), 4.0 - depth + .25 * cos(phase));
      float intensity = effect < 1.5 ? seasons.z : effect < 2.5 ? seasons.y + .35 * seasons.x : effect < 3.5 ? weather.z : weather.y;
      light = intensity * smoothstep(0.0, .12, fall) * (1.0 - smoothstep(.89, 1.0, fall));
      warm = c;
      leafAngle = vec2(cos(phase), sin(phase));
    }
    vec4 eye = view * vec4(world, 1.0);
    float depth = -eye.z;
    light *= smoothstep(.3, 1.2, depth) * (1.0 - smoothstep(9.0, 21.0, depth));
    float size = effect < .5 ? 3.5 + c * 6.0 : effect < 1.5 ? 13.0 + c * 4.0 : effect < 2.5 ? 7.0 + c * 3.0 : effect < 3.5 ? 3.2 + c * 5.0 : 17.0 + c * 17.0;
    gl_PointSize = clamp(size / max(.65, depth * .35), 1.0, 35.0) * pixelRatio;
    gl_Position = projection * eye;
  }
`;

const dustFragment = `
  precision mediump float;
  varying float light;
  varying float warm;
  varying vec2 leafAngle;
  varying float effect;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float radius = length(p);
    float core = exp(-radius * radius * 10.0);
    float glow = (1.0 - smoothstep(.12, .95, radius)) * .26;
    vec3 tint = mix(vec3(.87, .96, .67), vec3(1.0, .88, .57), warm);
    float alpha = core + glow;
    if (effect > .5 && effect < 2.5) {
      vec2 q = vec2(dot(p, leafAngle), dot(p, vec2(-leafAngle.y, leafAngle.x)));
      if (effect < 1.5) {
        float taper = pow(max(.001, 1.0 - abs(q.x)), .61);
        float serration = .94 + .06 * cos(q.x * 38.0);
        float silhouette = abs(q.y) / max(.02, (.46 + .08 * sin(q.x * 2.0)) * taper * serration);
        alpha = (1.0 - smoothstep(.77, 1.0, silhouette)) * (1.0 - smoothstep(.81, .97, abs(q.x))) * .95;
        tint = mix(vec3(.62, .13, .053), vec3(.98, .73, .23), warm);
        tint += vec3(.17, .12, .07) * (1.0 - smoothstep(.0, .075, abs(q.y - .025 * sin(q.x * 4.0))));
      } else {
        alpha = (1.0 - smoothstep(.46, .94, length(q * vec2(1.1, 1.75)))) * .84;
        tint = mix(vec3(.95, .44, .58), vec3(1.0, .96, .89), warm);
      }
    } else if (effect > 2.5 && effect < 3.5) {
      tint = vec3(.88, .94, 1.0);
      alpha = .90 * (1.0 - smoothstep(.16, .88, radius));
    } else if (effect > 3.5) {
      tint = mix(vec3(.67, .77, .83),vec3(.87,.94,.97),warm);
      float streak = abs(p.x + p.y * (.15 + warm*.12));
      float taper = smoothstep(-1.0,-.58,p.y)*(1.0-smoothstep(.05,1.0,p.y));
      alpha = (1.0 - smoothstep(.012, .068, streak)) * taper * (.50 + warm*.34);
    }
    gl_FragColor = vec4(tint, light * alpha);
  }
`;

const mistVertex = `
  precision mediump float;
  attribute vec4 ribbon;
  uniform mat4 view;
  uniform mat4 projection;
  uniform float time;
  varying vec2 film;
  varying float depth;
  varying float seed;
  void main() {
    float distance = ribbon.z;
    float offset = ribbon.w;
    float path = 1.65 * sin(distance * .24) - .8 * sin(distance * .47);
    float drift = .55 * sin(time * .18 + offset);
    vec3 point = vec3(path + offset + drift + ribbon.x * 3.3 + ribbon.y * .94,
      .91 + ribbon.y * .92, 4.0 - distance + ribbon.x * .49);
    vec4 eye = view * vec4(point, 1.0);
    film = ribbon.xy;
    seed = offset;
    depth = -eye.z;
    gl_Position = projection * eye;
  }
`;

const mistFragment = `
  precision mediump float;
  uniform float time;
  varying vec2 film;
  varying float depth;
  varying float seed;
  void main() {
    vec2 p = film;
    float feather = (1.0 - smoothstep(.40, 1.0, abs(p.x))) * (1.0 - smoothstep(.49, 1.0, abs(p.y)));
    float vapor = sin(p.x * 6.0 + p.y * 3.0 + sin(p.y * 8.0 + p.x * 3.0 - time * .25) + seed + time * .21);
    float low = exp(-pow((p.y + .36) * 2.5, 2.0)) * (.30 + vapor * .15);
    float ray = exp(-abs(p.x - .09 + .06 * sin(p.y * 7.0 + seed)) * 6.1) * (.16 + vapor * .048);
    float fade = smoothstep(1.1, 4.2, depth) * (1.0 - smoothstep(13.0, 31.0, depth));
    vec3 light = mix(vec3(.57, .66, .59), vec3(.92, .84, .65), ray * 1.8);
    gl_FragColor = vec4(light, feather * fade * (low * .28 + ray * .29));
  }
`;

export function createAtmosphere(gl, makeProgram, arch) {
  function createPass(vertex, fragment, variable, values, components) {
    const program = makeProgram(gl, vertex, fragment);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(values), gl.STATIC_DRAW);
    const attribute = gl.getAttribLocation(program, variable);
    const names = ["view", "projection", "arch", "focus", "time", "gate", "aperture", "burst", "pixelRatio", "seasons", "weather"];
    const uniforms = Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, name)]));
    return { program, buffer, attribute, components, uniforms, count: values.length / components };
  }

  const portal = createPass(quadVertex, quadFragment, "corner", [-1,-1, 1,-1, -1,1, 1,1], 2);
  const specks = [];
  let seed = (Math.random() * 4294967296) >>> 0;
  function sample() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  for (const [group, count] of [92, 250, 52, 375, 265, 1120, 4150].entries()) {
    for (let i = 0; i < count; i++) specks.push(sample(), sample(), sample(), group);
  }
  const dust = createPass(dustVertex, dustFragment, "speck", specks, 4);
  const mistAnchors = [];
  for (let d = 99; d > 2; d -= 3.65) {
    const drift = Math.sin(d * 1.7) * 2.1;
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) {
      mistAnchors.push(x, y, d, drift);
    }
  }
  const mist = createPass(mistVertex, mistFragment, "ribbon", mistAnchors, 4);

  return {
    draw(camera, style) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      function draw(pass, primitive) {
        const { uniforms } = pass;
        gl.useProgram(pass.program);
        gl.bindBuffer(gl.ARRAY_BUFFER, pass.buffer);
        gl.enableVertexAttribArray(pass.attribute);
        gl.vertexAttribPointer(pass.attribute, pass.components, gl.FLOAT, false, 0, 0);
        gl.uniformMatrix4fv(uniforms.view, false, camera.view);
        gl.uniformMatrix4fv(uniforms.projection, false, camera.projection);
        gl.uniform3fv(uniforms.arch, arch);
        gl.uniform3fv(uniforms.focus, style.focus);
        gl.uniform1f(uniforms.time, style.time);
        gl.uniform1f(uniforms.gate, style.gate);
        gl.uniform1f(uniforms.aperture, style.aperture);
        gl.uniform1f(uniforms.burst, style.burst);
        gl.uniform1f(uniforms.pixelRatio, style.resolution);
        gl.uniform4fv(uniforms.seasons, style.seasons);
        gl.uniform4fv(uniforms.weather, style.weather);
        gl.drawArrays(primitive, 0, pass.count);
        gl.disableVertexAttribArray(pass.attribute);
      }
      draw(mist, gl.TRIANGLES);
      if (style.gate > .014) draw(portal, gl.TRIANGLE_STRIP);
      draw(dust, gl.POINTS);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
  };
}
