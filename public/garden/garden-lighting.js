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

function makeTexture(gl, source, placeholder, onReady, anisotropic = false) {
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
  image.src = source;
  return texture;
}

export function loadGardenTextures(gl, onReady) {
  return {
    materials: makeTexture(gl, "/garden/assets/garden-material.webp", [145, 139, 121, 255], onReady),
    foliage: makeTexture(gl, "/garden/assets/garden-foliage.webp", [0, 0, 0, 0], onReady),
    path: makeTexture(gl, "/garden/assets/garden-gravel.webp", [120, 111, 93, 255], onReady, true),
    plants: makeTexture(gl, "/garden/assets/woodland-plants.webp", [0, 0, 0, 0], onReady),
    natural: makeTexture(gl, "/garden/assets/woodland-natural.webp", [0, 0, 0, 0], onReady),
    stops: makeTexture(gl, "/garden/assets/woodland-stops.webp", [0, 0, 0, 0], onReady),
    features: makeTexture(gl, "/garden/assets/woodland-features.webp", [0, 0, 0, 0], onReady)
  };
}

const shadowVertex = `
  attribute vec3 position;
  attribute float material;
  attribute vec2 texCoord;
  varying mediump float surfaceKind;
  varying mediump vec2 atlasUV;
  ${shadowProjection}
  void main() {
    surfaceKind = material;
    atlasUV = texCoord;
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
  void main() {
    float coverage = 1.0;
    if (surfaceKind > 8.5) coverage = texture2D(featuresTexture, atlasUV).a;
    else if (surfaceKind > 7.5) coverage = texture2D(stopsTexture, atlasUV).a;
    else if (surfaceKind > 6.5) coverage = texture2D(naturalTexture, atlasUV).a;
    else if (surfaceKind > 5.5) coverage = texture2D(plantsTexture, atlasUV).a;
    else if (surfaceKind > 4.5) coverage = texture2D(foliageTexture, atlasUV).a;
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
    update(point, geometry, drawGeometry) {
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
      drawGeometry();
      for (const { location } of attributes) gl.disableVertexAttribArray(location);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.clearColor(0, 0, 0, 0);
    }
  };
}
