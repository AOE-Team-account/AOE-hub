// Wildlife stays positioned in the same world as the trail. Photo cutouts add fur
// and feather detail while depth testing lets trunks and undergrowth hide them.
const imageSources = {
  motion: ["wildlife-motion.webp", 3, 2],
  resting: ["wildlife-resting.webp", 2, 1],
  nest: ["wildlife-nest.webp", 1, 1],
  birds: ["wildlife-jays-hummingbirds.webp", 3, 2, [[0,.345,.673,1],[0,1/3,2/3,1]]],
  wings: ["wildlife-jay-flight.webp", 2, 2],
  bees: ["wildlife-bumblebee.webp", 2, 1]
};

const vertexSource = `
  attribute vec3 position;
  attribute vec2 uv;
  uniform mat4 view;
  uniform mat4 projection;
  varying vec2 sampleUV;
  varying float distanceToCamera;
  void main() {
    vec4 inView = view * vec4(position,1.0);
    sampleUV = uv;
    distanceToCamera = -inView.z;
    gl_Position = projection * inView;
  }
`;
const fragmentSource = `
  precision mediump float;
  uniform sampler2D image;
  uniform float opacity;
  uniform float overcast;
  uniform float shadow;
  varying vec2 sampleUV;
  varying float distanceToCamera;
  void main() {
    if (shadow > .5) {
      float footprint = pow(max(0.0,1.0-length((sampleUV-.5)*2.0)),1.6);
      gl_FragColor = vec4(.11,.10,.08,footprint*opacity*.32);
      return;
    }
    vec4 color = texture2D(image,sampleUV);
    if (color.a < .035) discard;
    vec3 shade = mix(vec3(.86,.85,.72),vec3(.64,.70,.68),overcast*.48);
    float haze = smoothstep(4.0,24.0,distanceToCamera);
    color.rgb = mix(color.rgb*shade,vec3(.54,.59,.48),haze*.62);
    gl_FragColor = vec4(color.rgb,color.a*opacity*(1.0-smoothstep(18.0,32.0,distanceToCamera)));
  }
`;

const mix = (a,b,t) => a + (b-a)*t;
const clamp = (x) => Math.max(0, Math.min(1,x));
const smooth = (x) => clamp(x)**2*(3-2*clamp(x));
const cycle = (x) => x-Math.floor(x);
const pathX = (d) => 1.65*Math.sin(d*.24)-.8*Math.sin(d*.47);

function trunkContact(surface, fraction, camera) {
  const start = mix(surface[1].position[1],surface[4].position[1],fraction*.95);
  const index = surface.findIndex((point) => point.position[1] >= start);
  const a = surface[index-1], b = surface[index];
  const t = (start-a.position[1])/(b.position[1]-a.position[1]);
  const radius = mix(a.radius,b.radius,t);
  const angle = [0, 2].map((axis) => camera.backward[axis]*.77-camera.right[axis]*.64);
  const length = Math.hypot(...angle) || 1;
  const position = a.position.map((value,axis)=>mix(value,b.position[axis],t));
  position[0] += angle[0]/length*(radius+.009);
  position[2] += angle[1]/length*(radius+.009);
  return { position, tilt: Math.atan2((b.position[0]-a.position[0])*camera.right[0]+
    (b.position[2]-a.position[2])*camera.right[2], b.position[1]-a.position[1]) };
}

function readFrames(image, columns, rows, divisions) {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image,0,0);
  const frames = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const x = Math.round((divisions?.[row][column] ?? column/columns)*image.width);
      const y = Math.round(row*image.height/rows);
      const w = Math.round((divisions?.[row][column+1] ?? (column+1)/columns)*image.width)-x;
      const h = Math.round((row+1)*image.height/rows)-y;
      const pixels = context.getImageData(x,y,w,h).data;
      let left = w, right = 0, top = h, bottom = 0;
      for (let py = 0; py < h; py++) {
        for (let px = 0; px < w; px++) {
          if (pixels[(py*w+px)*4+3] < 42) continue;
          left = Math.min(left,px);
          right = Math.max(right,px);
          top = Math.min(top,py);
          bottom = Math.max(bottom,py);
        }
      }
      if (right <= left || bottom <= top) throw new Error("Wildlife frame is empty");
      left = Math.max(0,left-3);
      right = Math.min(w-1,right+3);
      top = Math.max(0,top-3);
      bottom = Math.min(h-1,bottom+3);
      frames.push({
        left: (x+left)/image.width, right: (x+right)/image.width,
        top: (y+top)/image.height, bottom: (y+bottom)/image.height,
        aspect: (right-left)/(bottom-top)
      });
    }
  }
  return frames;
}

export function createGardenWildlife(gl, makeProgram, places, onReady) {
  const program = makeProgram(gl,vertexSource,fragmentSource);
  const buffer = gl.createBuffer();
  const position = gl.getAttribLocation(program,"position");
  const uv = gl.getAttribLocation(program,"uv");
  const view = gl.getUniformLocation(program,"view");
  const projection = gl.getUniformLocation(program,"projection");
  const opacity = gl.getUniformLocation(program,"opacity");
  const overcast = gl.getUniformLocation(program,"overcast");
  const shadow = gl.getUniformLocation(program,"shadow");
  const atlases = {};
  const seed = Math.floor(Math.random()*4294967296);
  let ready = false;

  function variation(key, lap, channel) {
    let bits = seed ^ Math.imul(key+319, 0x9e3779b1) ^ Math.imul(lap+23, 0x85ebca6b) ^ Math.imul(channel+7, 0x27d4eb2d);
    bits = Math.imul(bits ^ bits>>>16, 0x7feb352d);
    bits = Math.imul(bits ^ bits>>>15, 0x846ca68b);
    return ((bits ^ bits>>>16)>>>0)/4294967296;
  }

  function encounter(time,key,seconds) {
    const period = seconds*(.79+variation(key,0,0)*.56);
    const clock = time/period + variation(key,0,1);
    const lap = Math.floor(clock);
    return { phase:cycle(clock), chance:variation(key,lap,2),
      bearing:variation(key,lap,3)*2*Math.PI, reach:variation(key,lap,4),
      direction:variation(key,lap,5)<.5 ? -1 : 1,
      pace:.80+variation(key,lap,6)*.43, offset:variation(key,lap,7) };
  }

  function loadAtlas([name,[source,columns,rows,divisions]]) {
    return new Promise((resolve,reject)=>{
    const image = new Image();
    image.onerror = reject;
    image.onload = () => {
      try {
        if (gl.isContextLost()) { resolve(); return; }
        const frames = readFrames(image,columns,rows,divisions);
        const texture = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D,texture);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
        atlases[name] = { texture, frames };
        resolve();
      } catch (error) { reject(error); }
    };
    image.src = new URL("assets/"+source,import.meta.url).href;
    });
  }
  const assets = Object.entries(imageSources);
  Promise.all(assets.slice(0,3).map(loadAtlas)).then(()=>{
    ready = Boolean(atlases.motion && atlases.resting && atlases.nest);
    onReady();
  }).catch(()=>{ /* Keep the mesh wildlife when an image is unavailable. */ });
  for (const asset of assets.slice(3)) loadAtlas(asset).then(onReady).catch(()=>{});

  function actors(time,camera,seasons) {
    const items = [];
    const [spring,summer,autumn] = seasons;
    const birdSeason = spring+summer+autumn;
    const squirrelSeason = spring+summer*.91+autumn*.84;
    if (squirrelSeason > .005 && ready) for (const [index,anchor] of [8.8,16.4,24.4,29.9].entries()) {
      const event = encounter(time,7+index,9.1+index*.63);
      const { phase } = event;
      if (event.chance < .21 || phase < .07 || phase > .965) continue;
      const distance = anchor+(event.offset-.5)*2.6;
      const presence = squirrelSeason*smooth((phase-.07)/.067)*smooth((.965-phase)/.076);
      if (index === 2) {
        const rise = smooth((phase-.105)/.40)-smooth((phase-.63)/.32);
        const moving = smooth(rise/.14)*smooth((1-rise)/.14);
        const contact = trunkContact(places.climbSurface,clamp(rise+Math.sin(time*15.0)*moving*.014),camera);
        const turn = smooth((phase-.54)/.076)-smooth((phase-.951)/.047);
        const descending = turn > .5;
        const roll = contact.tilt + turn*Math.PI + Math.sin(time*15.0)*moving*.028;
        items.push({ center:contact.position,atlas:"resting",frame:0,width:.36,maxHeight:.58,angle:roll,
          flip:descending, anchor:[descending ? .13 : .87,.42], opacity:presence });
      } else {
        const swing = smooth((phase-.13)/(.47+event.reach*.29));
        const range = 1.72+event.reach*.47;
        const crossing = mix(-range,range,swing)*event.direction;
        const speed = smooth(swing/.21)*smooth((1-swing)/.22);
        const gait = cycle(time*4.6*event.pace+event.offset);
        const frame = speed < .14 ? 1 : [2,1,0,0,1,2][Math.floor(gait*6)];
        const bob = Math.max(0,Math.sin(gait*2*Math.PI))**2*speed*.079;
        const floor = .137*Math.max(0,Math.abs(crossing)-1.16)**1.35;
        const bend = Math.sin(swing*Math.PI)*(event.reach+.2)*.45;
        items.push({ center:[pathX(distance)+crossing,.025+bob+floor,4-distance+bend+Math.sin(event.bearing)*swing*.82],
          atlas:"motion",frame,width:.49+event.reach*.12,maxHeight:.39,flip:event.direction<0,bottom:true,
          ground: .022+floor, opacity:presence });
      }
    }
    if (birdSeason > .005 && ready) for (const [index,place] of places.nests.entries()) {
      const event = encounter(time,20+index,12+index*1.08);
      if (spring > .005 && variation(26,index,0) > .24) {
        items.push({ center:place.nest,atlas:"nest",frame:0,width:.38,maxHeight:.28,bottom:true,opacity:spring });
      }
      if (event.chance < .26) continue;
      const exit = smooth((event.phase-.72)/.14);
      items.push({ center:place.perch,atlas:"resting",frame:1,width:.212,maxHeight:.19,flip:event.direction<0,bottom:true,
        opacity:birdSeason*smooth(event.phase/.13)*(1-exit) });
      if (place.distance > 21) continue;
      const flight = clamp((event.phase-.30)/.43);
      if (flight <= 0 || flight >= 1) continue;
      const travel = (flight-.5)*(1.4+event.reach*2.2);
      const flap = cycle(time*5.0*event.pace+event.offset);
      items.push({
        center:[pathX(place.distance)+travel*Math.cos(event.bearing),1.42+(event.offset+.24)*Math.sin(Math.PI*flight),
          4-place.distance+travel*Math.sin(event.bearing)+.34*Math.sin(flight*Math.PI*2)],
        atlas:"motion",frame:[3,4,5,4][Math.floor(flap*4)],width:.30,maxHeight:.24,
        flip:Math.cos(event.bearing)<0,angle:(.5-flight)*event.direction*.25,
        opacity:birdSeason*smooth(flight/.17)*smooth((1-flight)/.17)
      });
    }
    if (birdSeason > .005 && atlases.birds) addGardenBirds(items,time,birdSeason);
    if (summer > .005 && atlases.bees) addBees(items,time,summer);
    return items;
  }

  function addGardenBirds(items,time,visibility) {
    for (const [i,{perch,inward}] of places.birdStations.entries()) {
      const event = encounter(time,37+i,11.7+i*2.8);
      const { phase } = event;
      if (event.chance < .15) continue;
      const takeoff = .24+event.offset*.14, landing = takeoff+.38+event.reach*.14;
      const flying = phase > takeoff && phase < landing;
      const t = clamp((phase-takeoff)/(landing-takeoff));
      const route = smooth(t);
      const flight = Math.sin(route*Math.PI);
      const loop = Math.sin(route*2*Math.PI)*flight;
      const flap = cycle(time*(i ? 4.7 : 5.4)*event.pace+event.offset);
      let atlas = "birds", frame = i;
      if (flying) {
        atlas = atlases.wings && (flap < .33 || flap > .70 || t > .29 && t < .64) ? "wings" : "birds";
        frame = atlas === "birds" ? 3+i : i*2 + Number(flap > .70 || t > .29 && t < .64);
      }
      const direction = event.direction*inward;
      const flip = flying ? (t < .5 ? direction<0 : direction>0) : (t === 1 ? direction>0 : direction<0);
      const anchorY = !flying ? (i === 0 ? .88 : .91)
        : atlas === "birds" ? (i === 0 ? .39 : .72) : [.80,.66,.36,.63][frame];
      items.push({
        center:[perch[0]+direction*flight*(.97+event.reach*1.07)+loop*.22,
          perch[1]+.025+flight*(.48+event.offset*1.02)+loop*.17,
          perch[2]+loop*(.76+event.reach)*event.direction+flight*Math.sin(event.bearing)*1.07],
        atlas,frame,width:i ? .40 : .36,maxHeight:.31,
        flip,anchor:[flying ? .53 : flip ? .35 : .65,anchorY],
        angle:flying ? Math.cos(route*Math.PI)*.19*inward : 0,
        opacity:visibility*smooth(phase/.11)*smooth((1-phase)/.11)
      });
    }
    for (const [index,flower] of places.hummingbirdFlowers.entries()) {
      const event = encounter(time,49+index,7.4+index*.82);
      const { phase } = event;
      if (event.chance < .28) continue;
      const hop = smooth((phase-.34)/.15)-smooth((phase-.78)/.095);
      const sway = Math.sin(time*9.0+event.offset*8)*.017;
      const approach = smooth((phase-.09)/.15)-smooth((phase-.26)/.085);
      const side = event.direction;
      const wingsUp = cycle(time*11*event.pace+event.offset)<.49;
      items.push({
        center:[flower[0]+side*(.23+hop*(.20+event.reach*.42)-approach*.123)+sway,
          flower[1]+.096+hop*(.09+event.offset*.24)+sway*.5,flower[2]+.05+hop*Math.sin(event.bearing)*.64],
        atlas:"birds",frame:wingsUp ? 2 : 5,width:.174,maxHeight:.14,
        flip:side>0,anchor:[.59,wingsUp ? .63 : .38],angle:side*(hop*.13+approach*.09),
        opacity:visibility*smooth(phase/.16)*smooth((1-phase)/.17)
      });
    }
  }

  function addBees(items,time,summer) {
    for (const [i,flower] of places.beeFlowers.entries()) {
      const event = encounter(time,67+i,7.7+i%5);
      const { phase, bearing } = event;
      if (event.chance < .43) continue;
      const cruise = Math.sin(phase*Math.PI);
      const tour = bearing + (phase*2*Math.PI)*event.direction;
      const range = (.10+event.reach*.46)*cruise;
      const dip = Math.sin(phase*3*Math.PI+bearing);
      items.push({
        center:[flower[0]+Math.cos(tour)*range,flower[1]+dip*range*.38+.069*cruise,
          flower[2]+Math.sin(tour)*range*.86],
        atlas:"bees",frame:cycle(time*14*event.pace+event.offset)<.5?0:1,
        width:.047+event.offset*.013,maxHeight:.044,flip:Math.sin(tour)*event.direction>0,
        angle:dip*.29,opacity:summer*smooth(phase/.15)*smooth((1-phase)/.16)
      });
    }
  }

  return {
    get ready() { return ready; },
    draw(camera,time,seasons,cloud) {
      if (!ready && !atlases.birds) return;
      const depthOf = (item) => -camera.backward.reduce((d,value,axis)=>d+value*(item.center[axis]-camera.position[axis]),0);
      const sprites = actors(time,camera,seasons).map(item=>({ ...item,depth:depthOf(item) }))
        .filter(item=>item.depth>.36 && item.depth<31).sort((a,b)=>b.depth-a.depth);
      if (!sprites.length) return;
      gl.useProgram(program);
      gl.uniformMatrix4fv(view,false,camera.view);
      gl.uniformMatrix4fv(projection,false,camera.projection);
      gl.uniform1f(overcast,cloud);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
      gl.enableVertexAttribArray(position);
      gl.enableVertexAttribArray(uv);
      gl.vertexAttribPointer(position,3,gl.FLOAT,false,20,0);
      gl.vertexAttribPointer(uv,2,gl.FLOAT,false,20,12);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      for (const item of sprites) {
        gl.uniform1f(opacity,item.opacity);
        if (item.ground !== undefined) {
          const [x,,z] = item.center;
          const vertices = [];
          for (const [u,v] of [[0,0],[1,0],[0,1],[1,1]]) {
            vertices.push(x+(u-.5)*item.width*.87,item.ground,z+(v-.5)*.27,u,v);
          }
          gl.uniform1f(shadow,1);
          gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(vertices),gl.STREAM_DRAW);
          gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
        }
        gl.uniform1f(shadow,0);
        const atlas = atlases[item.atlas];
        const frame = atlas.frames[item.frame];
        const height = Math.min(item.maxHeight,item.width/frame.aspect);
        const width = height*frame.aspect;
        const cosine = Math.cos(item.angle ?? 0), sine = Math.sin(item.angle ?? 0);
        const vertices = [];
        for (const [u,v] of [[0,0],[1,0],[0,1],[1,1]]) {
          const x = (u-(item.anchor?.[0] ?? .5))*width;
          const y = ((item.anchor?.[1] ?? (item.bottom ? 1 : .5))-v)*height;
          const px = x*cosine-y*sine, py = x*sine+y*cosine;
          for (let axis=0;axis<3;axis++) vertices.push(item.center[axis]+camera.right[axis]*px+camera.up[axis]*py);
          vertices.push(mix(frame.left,frame.right,item.flip ? 1-u : u),mix(frame.top,frame.bottom,v));
        }
        gl.bindTexture(gl.TEXTURE_2D,atlas.texture);
        gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(vertices),gl.STREAM_DRAW);
        gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.disableVertexAttribArray(position);
      gl.disableVertexAttribArray(uv);
    }
  };
}
