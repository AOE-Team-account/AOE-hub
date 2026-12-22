const surfaceSelector = [
  ".walk-actions > :is(button,a)",
  ".garden-climate > summary",
  ".garden-climate-panel",
  ".walk-stop",
  ".walk-open",
  ".walk-marker",
  ".carousel-paper",
  ".carousel-controls",
  ".chapter-camera",
  ".chapter-discovery",
  ".journey-dock",
  ".walk-dialog",
  ".journal-dialog"
].join(",");

const sample = (low,high) => low+Math.random()*(high-low);
const clamp = (value,low,high) => Math.min(high,Math.max(low,value));

function makeLayer(parent, modal) {
  const canvas = document.createElement("canvas");
  canvas.className = modal ? "garden-rain-splash garden-rain-splash--dialog" : "garden-rain-splash";
  canvas.setAttribute("aria-hidden","true");
  canvas.hidden = true;
  parent.append(canvas);
  return { canvas, context:canvas.getContext("2d"), owner:parent, modal, width:0, height:0, ratio:0 };
}

function roundedEdge(shape, u) {
  const length = Math.min(u,shape.bounds.width-u);
  if (length >= shape.radiusX) return shape.bounds.top;
  const angle = length/shape.radiusX - 1;
  return shape.bounds.top + shape.radiusY*(1-Math.sqrt(1-angle*angle));
}

function describe(surface) {
  const bounds = surface.getBoundingClientRect();
  const [x,y=x] = getComputedStyle(surface).borderTopLeftRadius.split(" ");
  const toPixels = (size,base) => (parseFloat(size) || 0)*(size.endsWith("%") ? base/100 : 1);
  return {
    surface,bounds,
    radiusX:Math.min(bounds.width*.5,toPixels(x,bounds.width)),
    radiusY:Math.min(bounds.height*.5,toPixels(y,bounds.height))
  };
}

export function createGardenPrecipitation(journey, dialog) {
  const modalDialogs = [dialog,document.querySelector(".journal-dialog")].filter(Boolean);
  const layers = [makeLayer(document.body,false),...modalDialogs.map(modal=>makeLayer(modal,true))];
  const surfaces = [...new Set([...journey.querySelectorAll(surfaceSelector),...document.querySelectorAll(".journey-dock,.journal-dialog")])];
  const drops = [];
  let activeLayer = layers[0];
  let targets = [];
  let previous = 0, measured = -Infinity, budget = 0;

  function refresh(now, layer) {
    measured = now;
    const visible = new Map();
    for (const surface of surfaces) {
      if (surface.closest("[hidden],[inert],dialog:not([open])")) continue;
      if (layer.modal && surface.closest("dialog") !== layer.owner) continue;
      const scene = surface.closest(".walk-frame");
      const fade = scene?.style.getPropertyValue("--garden-fade");
      if (fade && Number(fade)<.56) continue;
      const shape = describe(surface);
      const { bounds } = shape;
      if (bounds.width<24 || bounds.height<16 || bounds.bottom<0 || bounds.top>innerHeight ||
          bounds.right<0 || bounds.left>innerWidth) continue;
      visible.set(surface,shape);
    }
    targets = [...visible.values()];
    for (let i=drops.length-1;i>=0;i--) {
      const drop=drops[i], shape=visible.get(drop.surface);
      if (!shape || Math.abs(drop.top-shape.bounds.top)>23) {
        drops.splice(i,1);
        continue;
      }
      const u = shape.bounds.width*drop.u;
      drop.x = shape.bounds.left+u;
      drop.y = roundedEdge(shape,u)+.8;
      drop.top = shape.bounds.top;
      drop.bottom = shape.bounds.bottom;
    }
  }

  function release(snow) {
    if (!targets.length) return;
    const shape = targets[Math.floor(Math.random()*targets.length)];
    const { surface,bounds } = shape;
    const u = sample(.065,.935), offset = bounds.width*u;
    const x = bounds.left+offset, y = roundedEdge(shape,offset)+.8;
    const top = document.elementFromPoint(x,clamp(y+4,0,innerHeight-1));
    if (!top || !surface.contains(top)) return;
    const frontSurface = top.closest(surfaceSelector);
    if (frontSurface && frontSurface !== surface && frontSurface.getBoundingClientRect().top < y+4) return;
    const side = Math.random()>.5 ? 1 : -1;
    const mass = Math.random()**2;
    drops.push({
      surface,u,x,y,side,snow,mass,top:bounds.top,bottom:bounds.bottom,
      age:snow ? -sample(.19,.44) : -sample(.039,.11),
      life:snow ? sample(.65,1.55) : sample(.46,.98),
      speed:sample(84,158),size:snow ? sample(.65,1.75) : .43+mass*.99,
      wind:sample(12,36),trail:sample(.16,.32),runoff:!snow && Math.random()<.23,
      sparks:Array.from({length:mass>.43?4:2},()=>[sample(-27,27),sample(23,57),sample(.37,.83)])
    });
  }

  function stroke(context, x, y, tx, ty, color, alpha, size) {
    context.strokeStyle = `rgba(${color},${clamp(alpha,0,1)})`;
    context.lineWidth = size;
    context.beginPath();
    context.moveTo(x,y);
    context.lineTo(tx,ty);
    context.stroke();
  }

  function flake(context,drop,intensity) {
    const { age,x,y,size,side,life }=drop;
    if (age<0) {
      const drift = side*Math.sin(age*9)*2.1 + age*drop.wind*.59;
      const alpha = intensity*clamp(1+age/.46,0,1)*.78;
      context.fillStyle=`rgba(239,248,255,${alpha})`;
      context.beginPath();
      context.ellipse(x+drift,y+age*70,size*.78,size*.66,age*3,0,Math.PI*2);
      context.fill();
    } else {
      const stick = (1-age/life)*intensity;
      context.fillStyle=`rgba(236,246,252,${stick*.83})`;
      context.beginPath();
      context.ellipse(x,y,size*(.84+age*.17),size*.28,0,0,Math.PI*2);
      context.fill();
    }
  }

  function rain(context,drop,intensity) {
    const { age,x,y,wind,size,mass,side,life }=drop;
    if (age<0) {
      const tail = .026+mass*.019;
      stroke(context,x+wind*age,y+365*age,x+wind*(age-tail),y+365*(age-tail),
        "204,233,244",(.21+mass*.20)*intensity,size*.69);
      return;
    }
    const spread = Math.max(0,1-age/.23);
    if (spread>0) {
      for (const [vx,vy,glint] of drop.sparks) {
        const rise=160*age*age-vy*age;
        if (rise>1) continue;
        stroke(context,x+vx*age,y+rise,x+vx*Math.max(0,age-.018),y+rise+.45,
          "230,249,255",spread*glint*intensity,size*.64);
      }
      context.beginPath();
      context.ellipse(x,y+.35,.53+age*(15+mass*9),.27+age*2.8,0,0,Math.PI*2);
      context.strokeStyle=`rgba(175,217,233,${spread*.34*intensity})`;
      context.lineWidth=.54;
      context.stroke();
    }
    if (!drop.runoff) return;
    const slide = Math.max(0,age-drop.trail);
    const down = drop.speed*slide*slide;
    const drains = Math.max(0, y+down-drop.bottom);
    const opacity = (1-age/life)*intensity*Math.max(0,1-drains/13);
    const xx = x+side*(.45*Math.sin(slide*9)+slide*4);
    stroke(context,xx,y+down,xx-slide*side*.61,y+Math.max(0,down-3.2-mass*3),
      "178,218,235",opacity*.34,size);
    context.fillStyle=`rgba(199,234,247,${opacity*.69})`;
    context.beginPath();
    context.ellipse(xx,y+down,size*.66,size*(1.03+slide*.67),side*.19,0,Math.PI*2);
    context.fill();
  }

  return function draw(now, rainfall, snowfall, moving, visible) {
    const elapsed = Math.min(.07,(now-previous)/1000);
    previous = now;
    const modal = layers.find(layer=>layer.modal && layer.owner.open);
    const layer = modal ?? layers[0];
    if (activeLayer!==layer || !visible || !moving || rainfall+snowfall<.025 || !layer.context) {
      activeLayer.canvas.hidden=true;
      activeLayer=layer;
      drops.length=0;
      budget=0;
      measured=-Infinity;
      if (!visible || !moving || rainfall+snowfall<.025 || !layer.context) return;
    }
    layer.canvas.hidden=false;
    const frame = layer.modal ? layer.owner.getBoundingClientRect() : {left:0,top:0,width:innerWidth,height:innerHeight};
    const ratio = Math.min(1.75,devicePixelRatio || 1);
    const width = Math.round(frame.width*ratio), height = Math.round(frame.height*ratio);
    if (layer.width!==width || layer.height!==height || layer.ratio!==ratio) {
      layer.width=layer.canvas.width=width;
      layer.height=layer.canvas.height=height;
      layer.ratio=ratio;
      measured=-Infinity;
    }
    if (now-measured>99) refresh(now,layer);
    budget+=elapsed*(rainfall*.91+snowfall*.52)*Math.min(28,targets.length*3.2);
    while (budget>=1) { release(Math.random()*(rainfall+snowfall)>rainfall); budget--; }
    const context=layer.context;
    context.setTransform(ratio,0,0,ratio,-frame.left*ratio,-frame.top*ratio);
    context.clearRect(frame.left,frame.top,frame.width,frame.height);
    context.lineCap="round";
    for (let i=drops.length-1;i>=0;i--) {
      const drop=drops[i];
      drop.age+=elapsed;
      if (drop.age>drop.life) {
        drops.splice(i,1);
      } else if (drop.snow) flake(context,drop,snowfall);
      else rain(context,drop,rainfall);
    }
  };
}
