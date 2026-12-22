export const vertexStride = 13;
export const sunlight = [-.51, .78, .36];
export const shadowProjection = `
  uniform vec3 shadowCenter;
  vec3 toShadow(vec3 position) {
    vec3 local = position - shadowCenter;
    return vec3(dot(local, vec3(.577, 0.0, .817)) / 14.0,
      dot(local, vec3(.638, .624, -.451)) / 16.0,
      -dot(local, vec3(-.51, .78, .36)) / 26.0);
  }
`;

export function makeTexture(gl, source, placeholder, onReady, anisotropic = false) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(placeholder));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  const image = new Image();
  image.decoding = "async";
  image.onload = () => {
    if (gl.isContextLost()) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    const powerOfTwo = (n) => (n & (n - 1)) === 0;
    if (powerOfTwo(image.width) && powerOfTwo(image.height)) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      const filter = anisotropic && gl.getExtension("EXT_texture_filter_anisotropic");
      if (filter) {
        const limit = gl.getParameter(filter.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
        gl.texParameterf(gl.TEXTURE_2D, filter.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(limit, 8));
      }
    }
    onReady();
  };
  image.src = new URL(source, import.meta.url).href;
  return texture;
}

export function loadGardenTextures(gl, onReady) {
  return {
    materials: makeTexture(gl, "assets/garden-material.webp", [145, 139, 121, 255], onReady),
    foliage: makeTexture(gl, "assets/garden-botanical-atlas.webp", [0, 0, 0, 0], onReady),
    path: makeTexture(gl, "assets/garden-trail-atlas.webp", [120, 111, 93, 255], onReady, true),
    plants: makeTexture(gl, "assets/woodland-plants.webp", [0, 0, 0, 0], onReady),
    natural: makeTexture(gl, "assets/woodland-natural.webp", [0, 0, 0, 0], onReady),
    stops: makeTexture(gl, "assets/woodland-stops.webp", [0, 0, 0, 0], onReady),
    features: makeTexture(gl, "assets/woodland-features.webp", [0, 0, 0, 0], onReady)
  };
}

export const seasonCover = `
  float seasonHash(vec3 cell) {
    return fract(sin(dot(cell, vec3(23.73, 41.36, 17.12))) * 257.97);
  }
  float seasonalCoverage(float kind, vec4 season) {
    if (kind == 11.0 || kind == 12.0)
      return clamp(season.x * .94 + season.y + season.z * .94, 0.0, 1.0);
    if (kind == 5.0 || kind == 6.0 || kind == 18.0)
      return 1.0 - season.w;
    if (kind == 13.0) return clamp(season.x + season.y + season.z * .22, 0.0, 1.0);
    if (kind == 14.0) return 1.0 - season.w;
    if (kind == 15.0 || kind == 16.0 || kind == 21.0 || kind == 22.0 || kind == 23.0 || kind == 25.0) return season.w;
    if (kind == 17.0 || kind == 19.0 || kind == 27.0 || kind == 30.0 || kind == 31.0) return season.x;
    if (kind == 20.0) return season.z;
    if (kind == 24.0) return season.y;
    if (kind == 32.0) return season.y;
    if (kind == 33.0) return season.x;
    if (kind == 34.0) return clamp(season.x+season.y+season.z*.12,0.0,1.0);
    return 1.0;
  }
  bool seasonalCut(float kind, vec4 season, vec3 p) {
    float cover = seasonalCoverage(kind, season);
    if ((kind == 5.0 || kind == 6.0) && season.y > .003) {
      float distance = 4.0 - p.z;
      float trailX = 1.65 * sin(distance*.24) - .8 * sin(distance*.47);
      float side = abs(p.x-trailX);
      float verge = smoothstep(1.30,1.61,side)*(1.0-smoothstep(3.0,4.44,side));
      float lowCanopy = 1.0-smoothstep(.61,1.22,p.y);
      float meadow = .71+.29*sin(distance*.55);
      cover *= 1.0-season.y*verge*lowCanopy*meadow*.89;
    }
    return cover < .999 && (cover <= .001 || seasonHash(floor(p * 43.0)) > cover);
  }
  vec2 botanicUV(vec2 coordinate, bool flower) {
    return vec2(coordinate.x*.498 + (flower ? .501 : .001), coordinate.y);
  }
`;

const shadowVertex = `
  attribute vec3 position;
  attribute float material;
  attribute vec2 texCoord;
  varying mediump float surfaceKind;
  varying mediump vec2 atlasUV;
  varying mediump vec3 originalPosition;
  ${shadowProjection}
  void main() {
    surfaceKind = material;
    atlasUV = texCoord;
    originalPosition = position;
    gl_Position = vec4(toShadow(position), 1.0);
  }
`;

const shadowFragment = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;
  #else
  precision mediump float;
  #endif
  uniform sampler2D foliageTexture;
  uniform sampler2D plantsTexture;
  uniform sampler2D naturalTexture;
  uniform sampler2D stopsTexture;
  uniform sampler2D featuresTexture;
  varying mediump float surfaceKind;
  varying mediump vec2 atlasUV;
  varying mediump vec3 originalPosition;
  uniform vec4 seasons;
  ${seasonCover}
  void main() {
    float kind = floor(surfaceKind + .5);
    if (kind == 17.0 || kind == 27.0 || seasonalCut(kind, seasons, originalPosition)) discard;
    float coverage = 1.0;
    if (kind == 9.0) coverage = texture2D(featuresTexture, atlasUV).a;
    else if (kind == 8.0) coverage = texture2D(stopsTexture, atlasUV).a;
    else if (kind == 7.0 || kind == 18.0) coverage = texture2D(naturalTexture, atlasUV).a;
    else if (kind == 6.0) coverage = texture2D(plantsTexture, atlasUV).a;
    else if (kind == 5.0 || kind == 12.0 || kind >= 32.0) coverage = texture2D(foliageTexture, botanicUV(atlasUV, kind >= 32.0)).a;
    if (coverage < .49) discard;
    float depth = gl_FragCoord.z * 255.0;
    gl_FragColor = vec4(floor(depth) / 255.0, fract(depth), 0.0, 1.0);
  }
`;

export function createGardenShadows(gl, makeProgram, textures, compact) {
  const size = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), compact ? 512 : 1024);
  const texture = gl.createTexture();
  const depth = gl.createRenderbuffer();
  const buffer = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, size, size);
  gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
  const ready = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  if (!ready) {
    gl.deleteFramebuffer(buffer);
    gl.deleteRenderbuffer(depth);
    gl.deleteTexture(texture);
    return null;
  }

  const program = makeProgram(gl, shadowVertex, shadowFragment);
  const center = gl.getUniformLocation(program, "shadowCenter");
  const season = gl.getUniformLocation(program, "seasons");
  const cutouts = ["foliage", "plants", "natural", "stops", "features"].map((name) => ({
    texture: textures[name],
    uniform: gl.getUniformLocation(program, name + "Texture")
  }));
  const attributes = [
    { location: gl.getAttribLocation(program, "position"), size: 3, offset: 0 },
    { location: gl.getAttribLocation(program, "material"), size: 1, offset: 40 },
    { location: gl.getAttribLocation(program, "texCoord"), size: 2, offset: 44 }
  ];
  return {
    texture, size,
    update(point, geometry, drawGeometry, seasons) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
      gl.viewport(0, 0, size, size);
      gl.clearColor(1, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, geometry);
      for (const { location, size, offset } of attributes) {
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, vertexStride * 4, offset);
      }
      for (const [index, { texture, uniform }] of cutouts.entries()) {
        gl.activeTexture(gl.TEXTURE0 + index);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform1i(uniform, index);
      }
      gl.uniform3fv(center, point);
      gl.uniform4fv(season, seasons);
      drawGeometry();
      for (const { location } of attributes) gl.disableVertexAttribArray(location);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.clearColor(0, 0, 0, 0);
    }
  };
}
