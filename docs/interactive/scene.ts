/* The animation draws packet routes separately from the machines and scenery.
   Waypoints describe topology, not geographic locations or network latency. */
function createScene(canvas: HTMLCanvasElement, pinLayer: HTMLElement, openDetail: (id: string) => void) {
    const ctx = canvas.getContext('2d')!;
    let W: number, H: number, env: ReturnType<typeof landscape>;
    let points: Record<string, number[]>, paths: Record<string, number[][]>;
    let managed: boolean, mobile: boolean, phase = 'overview', t = 0;
    const white = '#fff8df', gold = '#ffcb57', aqua = '#55f6ff';
    const names: Record<string, string> = {
        workstation:'Workstation', sandbox:'ACA sandbox', gateway:'APIM',
        proxy:'Egress proxy', repository:'Azure Repos'
    };

    function layout(mode: string, compact: boolean) {
        mobile = compact;
        managed = mode === 'managed';
        W = canvas.width = mobile ? 320 : 640;
        H = canvas.height = mobile ? 300 : 218;
        env = landscape(W,H,mobile);
        const [pc, sandbox, gate, repo, apim = []] = managed
            ? (mobile ? [[62,73],[258,73],[258,208],[62,208],[158,143]] :
                [[85,130],[259,130],[412,130],[556,130],[412,43]])
            : (mobile ? [[161,83],[67,208],[],[253,208]] :
                [[320,130],[116,130],[],[524,130]]);
        points = {workstation:pc, sandbox, repository:repo};
        if (managed) Object.assign(points, {proxy:gate, gateway:apim});
        paths = managed ? {
            bridge:[pc,sandbox],
            setup:mobile ? [pc,[62,143],apim] : [pc,[85,43],apim],
            create:mobile ? [apim,[208,143],[208,73],sandbox] : [apim,[259,43],sandbox],
            policy:mobile ? [gate,[258,143],apim] : [gate,apim],
            git:mobile ? [sandbox,gate,repo] : [sandbox,repo]
        } : {
            bridge:mobile ? [pc,[67,83],sandbox] : [pc,sandbox],
            prepare:mobile ? [pc,[253,83],repo] : [pc,repo],
            git:mobile ? [repo,[253,83],pc,[67,83],sandbox] : [repo,pc,sandbox]
        };
        pinLayer.replaceChildren();
        for (const [id,[x,y]] of Object.entries(points)) {
            const pin = document.createElement('button');
            pin.className = 'pin ' + id;
            pin.type = 'button';
            pin.setAttribute('aria-label', 'About ' + names[id]);
            pin.setAttribute('aria-haspopup','dialog');
            pin.style.left = (x / W * 100) + '%';
            pin.style.top = (y / H * 100) + '%';
            pin.innerHTML = '<span>' + names[id] + '</span>';
            pin.addEventListener('click',() => openDetail(id));
            pinLayer.append(pin);
        }
        render();
    }

    function line(waypoints: number[][], color: string, type: string, direction: number, speed = 40) {
        const path = new Path2D();
        let length = 0;
        const segments: {x: number, y: number, dx: number, dy: number, len: number, start: number}[] = [];
        waypoints.forEach(([x,y],i) => {
            if (i === 0) return path.moveTo(x,y);
            const [ox,oy] = waypoints[i-1];
            const len = Math.hypot(x-ox,y-oy);
            segments.push({x:ox,y:oy,dx:x-ox,dy:y-oy,len,start:length});
            length += len;
            path.lineTo(x,y);
        });
        ctx.save();
        ctx.lineJoin='round';
        ctx.lineWidth = type === 'git' ? 5 : 4;
        ctx.strokeStyle = '#181737d9';
        ctx.stroke(path);
        ctx.lineWidth = type === 'git' ? 2 : 1.65;
        ctx.strokeStyle = color;
        if (type !== 'git') {
            ctx.setLineDash(type === 'policy' ? [3,3] : [6,4]);
            ctx.lineDashOffset = -t * (direction || 1) * 5;
        }
        ctx.stroke(path);
        const n = Math.ceil(length / (mobile ? 70 : 94));
        for (let i = 0; i < n; i++) {
            const d = (i * length / n + t * speed + 34) % length;
            const k = direction === 0 ? (i % 2 === 0 ? 1 : -1) : direction;
            const at = k > 0 ? d : length-d;
            const s = segments.find(seg => seg.start + seg.len >= at)!;
            if (!s) continue;
            const f = (at-s.start)/s.len;
            ctx.save();
            ctx.translate(Math.round(s.x + s.dx*f),Math.round(s.y + s.dy*f));
            ctx.rotate(Math.atan2(s.dy*k,s.dx*k));
            ctx.fillStyle = '#1c1f35';
            ctx.fillRect(-5,-4,10,8);
            ctx.fillStyle = color;
            ctx.fillRect(-4,-3,8,6);
            ctx.fillStyle = '#fff';
            ctx.fillRect(1,-2,2,4);
            ctx.fillStyle = '#1c1f35';
            ctx.fillRect(5,-3,2,6);
            ctx.fillRect(7,-2,2,4);
            ctx.fillStyle = color;
            ctx.fillRect(4,-2,2,4);
            ctx.fillRect(6,-1,2,2);
            ctx.fillStyle = color + '75';
            ctx.fillRect(-12,-1,7,2);
            ctx.restore();
        }
        ctx.restore();
    }

    function routes() {
        const {bridge,setup,create,policy,git,prepare} = paths;
        if (!managed) {
            if (phase === 'prepare') line(prepare,gold,'policy',0);
            else if (phase === 'setup') line(bridge,gold,'policy',1);
            else if (phase === 'bridge' || phase === 'edit') line(bridge,white,'bridge',0);
            else line(git,aqua,'git',1);
            return;
        }
        if (phase === 'setup' || phase === 'create') {
            line(setup,gold,'policy',1);
            if (phase === 'create') line(create,gold,'policy',1);
            return;
        }
        if (phase === 'bridge' || phase === 'overview') line(bridge,white,'bridge',0,29);
        if (phase === 'bridge') return;
        line(policy,gold,'policy',Math.floor(t/2.5)%2 ? 1 : -1,28);
        if (phase === 'check') {
            line([points.sandbox,points.proxy],aqua,'git',1,33);
        } else line(git,aqua,'git',phase === 'push' ? 1 : -1);
    }

    function ambient() {
        const {sunX,sunY,horizon} = env;
        // Water glints and a small flock over the valley.
        for (let i = 0; i < 54; i++) {
            const amount = Math.sin(i*17.1+t*2);
            if (amount < 0) continue;
            const y = horizon + i*13%35;
            ctx.fillStyle = '#fff9d6';
            ctx.globalAlpha = amount*.8;
            ctx.fillRect(sunX + Math.round(Math.cos(i*6.85)*37), y, 1+Math.round(6*amount), 1);
        }
        ctx.globalAlpha = 1;
        const x = ((t * 3.6 + sunX+20) % (W+80)) - 40;
        for (const [i,dx,dy] of [[0,0,0],[1,12,-6],[2,23,-1],[3,-10,-5]]) {
            const b = Math.round(x+dx), y = Math.round(sunY-23+dy+Math.cos(t+i));
            const up = Math.round(Math.sin(t*4+i*3.7));
            ctx.fillStyle = '#34284d';
            ctx.fillRect(b,y,2,1);
            ctx.fillRect(b-2,y+up,2,1);
            ctx.fillRect(b+2,y+up,2,1);
        }
    }

    function render(clock = t, next = phase) {
        t = clock;
        phase = next;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(env.surface,0,0);
        ambient();
        routes();
        for (const [name,[x,y]] of Object.entries(points)) {
            ctx.save();
            ctx.translate(x,y);
            drawMachine(ctx,name,t);
            ctx.restore();
        }
    }
    return {layout,render};
}
