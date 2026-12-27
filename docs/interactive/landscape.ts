/* Original pixel scenery. Static layers are drawn once for each layout. */
function landscape(width: number, height: number, mobile: boolean) {
    const surface = document.createElement('canvas');
    surface.width = width;
    surface.height = height;
    const ctx = surface.getContext('2d')!;
    const W = width, H = height, horizon = Math.floor(H * .627);
    let seed = 819;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const pick = (array: string[]) => array[Math.floor(random() * array.length)];
    const box = (x: number, y: number, w: number, h: number, color: string | CanvasGradient) => {
        ctx.fillStyle = color;
        ctx.fillRect(Math.round(x), Math.round(y), Math.ceil(w), Math.ceil(h));
    };
    function gradient(y: number, h: number, colors: [number, string][]) {
        const g = ctx.createLinearGradient(0, y, 0, y + h);
        colors.forEach(([pos, color]) => g.addColorStop(pos, color));
        box(0, y, W, h, g);
    }
    const sunX = Math.round(W * (mobile ? .45 : .284));
    const sunY = Math.round(H * (mobile ? .212 : .337));
    const radius = mobile ? 18 : 24;
    gradient(0, horizon, [[0, '#7972c5'], [.20, '#cf91cb'], [.39, '#ffa7a0'], [.64, '#ffca8b'], [.95, '#ffeaa4']]);
    const glow = ctx.createRadialGradient(sunX, sunY, radius - 1, sunX, sunY, radius * 5.4);
    glow.addColorStop(0, '#ffef9ac9');
    glow.addColorStop(.58, '#ffc37950');
    glow.addColorStop(1, '#ffb37400');
    box(0, 0, W, horizon, glow);
    for (let i = 0; i < 105; i++) {
        const x = random() * W, y = random() * horizon * .56;
        if (i % 14 === 0 && y < 45) {
            box(x - 1, y, 3, 1, '#fff5d990');
            box(x, y - 1, 1, 3, '#fff5d990');
        } else box(x, y, 1, 1, '#ffefdb96');
    }
    for (let y = -radius; y <= radius; y++) {
        const l = Math.round(Math.sqrt((radius + .25) ** 2 - y * y));
        box(sunX - l, sunY + y, l * 2, 1, '#fffbd6');
    }

    function cloud(x: number, y: number, size: number, tint: string[]) {
        const [light, body, shade] = tint;
        const lumps = [[-.85, .17], [-.58, .38], [-.3, .29], [-.06, .63], [.27, .35], [.52, .26], [.77, .14]];
        const skyline: number[] = [];
        for (let i = -size; i < size; i += 2) {
            let high = 0;
            for (const [cx, r] of lumps) {
                high = Math.max(high, Math.sqrt(Math.max(0, (r * .77) ** 2 - (i / size - cx) ** 2)));
            }
            skyline.push(Math.ceil((high * .76 + random() * .03) * size / 2) * 2);
        }
        skyline.forEach((h, i) => {
            const left = x - size + 2 * i;
            box(left, y - h, 2, h + 1, light);
            const inner = Math.max(0, (skyline[i + 2] || 0) - 3);
            if (inner) box(left, y - inner, 2, inner, body);
            const base = Math.max(0, Math.round(inner * (.3 + .18 * Math.sin(i / 3))));
            if (base) box(left, y - base, 2, base, shade);
        });
        for (let i = 0; i < 8; i++) {
            box(x + (random() * 2 - 1.3) * size, y - 2 + random() * 7, size * (.13 + random() * .48), 1, pick(tint));
        }
    }
    const lilac = ['#ffb2a4', '#dd8db8', '#c881bb'];
    const peach = ['#ffe3aa', '#ffb794', '#fe9d99'];
    const pink = ['#ffce9f', '#ff9f9d', '#ef8ea8'];
    cloud(W * .05, 31, 69, lilac);
    cloud(W * .29, 26, 22, lilac);
    cloud(W * .95, 29, 85, lilac);
    cloud(W * .58, 39, 38, pink);
    cloud(W * .17, 57, 38, pink);
    cloud(W * .815, 65, 64, pink);
    cloud(W * .41, sunY - 6, 31, peach);
    for (let i = 0; i < W * .12; i++) {
        const y = 32 + random() * 55;
        box(random() * W, y, random() * 31, 1, y < 50 ? '#ffc8ad70' : '#ffe4aa90');
    }
    box(sunX - 37, sunY + 8, 26, 1, '#fffcd0');
    box(sunX + 7, sunY + 14, 31, 1, '#ffe8a6');
    box(sunX - 22, sunY + 17, 16, 1, '#ffd496');
    // Midpoint displacement gives each mountain its own silhouette.
    function profile(points: number[][], roughness: number) {
        const line: number[] = [];
        function trace(x: number, y: number, x2: number, y2: number) {
            if (x2 - x < 2) {
                line[x] = Math.round(y);
                return;
            }
            const mid = (x2 + x) >> 1;
            const level = (y + y2) / 2 + (random() - .5) * roughness * Math.pow(x2 - x, .69);
            trace(x, y, mid, level);
            trace(mid, level, x2, y2);
        }
        for (let i = 1; i < points.length; i++) {
            const [x, y] = points[i - 1], [x2, y2] = points[i];
            trace(Math.round(x * W), horizon - y, Math.round(x2 * W), horizon - y2);
        }
        return line;
    }
    function range(points: number[][], base: string, side: string, rim: string, snowy: boolean) {
        const tops = profile(points, 1.12);
        tops.forEach((y, x) => {
            const dir = x < sunX ? 1 : -1;
            const slope = (tops[x + dir * 5] || y) - y;
            box(x, y, 1, horizon - y, base);
            if (slope > 0) {
                const z = Math.max(1, Math.round(slope * (1.6 + random())));
                box(x, y, 1, z, side);
                if (slope > 1) box(x, y, 1, snowy ? Math.max(1, z * .32) : 1, rim);
                if (slope > 2) box(x, y + z + 2, 1, 2, side);
            }
        });
    }
    range([[0,51],[.12,61],[.20,39],[.23,47],[.29,28],[.39,65],[.42,55],[.47,66],[.60,27],[.68,57],[.76,40],[.83,63],[.88,49],[1,73]], '#ea8f9b','#ffb296','#ffe2b3', true);
    range([[0,44],[.08,71],[.19,34],[.23,41],[.30,15],[.39,48],[.41,37],[.48,56],[.59,20],[.65,36],[.69,30],[.78,74],[.80,64],[.82,68],[.89,32],[1,55]], '#ad74ae','#d983a3','#ffbe9e', true);
    range([[0,76],[.09,42],[.12,51],[.18,28],[.24,19],[.28,7],[.34,21],[.43,32],[.49,22],[.57,47],[.61,39],[.67,21],[.70,25],[.77,12],[.88,53],[.91,50],[1,69]], '#785fa1','#9467a9','#da81a3', false);
    function pine(x: number, base: number, h: number, color: string, hi: string) {
        box(x, base - h, h > 33 ? 2 : 1, h, color);
        for (let a = 1; a < h * .93; a++) {
            const w = Math.floor((a * .22 + .6) * (.84 + .23 * Math.sin(a * 39 / h) + random() * .31));
            const y = base - h + a;
            if (w > 0) {
                box(x - w, y, w * 2 + 1, 1, color);
                if (hi && random() > .42) box(x + (x > sunX ? -w : w), y, 1, 1, hi);
            }
        }
    }
    function forest(points: number[][], base: string, hi: string, size: number) {
        const line = profile(points, .47);
        line.forEach((y, x) => {
            box(x, y, 1, horizon - y, base);
            if (random() < .59) pine(x, y + 1, 2 + random() * size * (.4 + Math.abs(x / W - .4)), base, hi);
        });
    }
    forest([[0,40],[.14,27],[.24,6],[.33,2],[.50,15],[.62,7],[.79,1],[1,41]], '#544e8e','#78609f', 13);
    forest([[0,37],[.18,10],[.30,0],[.50,0],[.62,1],[.88,16],[1,27]], '#38396e','#544880', 9);
    gradient(horizon, H - horizon, [[0,'#fcac91'],[.13,'#db87a3'],[.47,'#775696'],[1,'#272652']]);
    for (let y = 0; y < H - horizon; y++) {
        let x = 0;
        while (x < W) {
            const n = 2 + Math.floor(random() * 20);
            if (Math.abs(x - sunX) < random() * 26 + y * .58) {
                box(x, horizon + y, n, 1, pick(['#ffd399','#ffeeb5','#ffb18e','#ff9e85']));
            } else {
                const dist = Math.abs(x - sunX) / W;
                box(x, horizon + y, n, 1, dist * 3 + random() > 1.1 ?
                    pick(['#45357475','#41478599','#74559483']) : pick(['#dda2c373','#ffe69e42','#7056a167']));
            }
            x += n;
        }
    }
    const shore = profile([[0,-2],[.16,-24],[.24,-45],[.35,-68],[.56,-70],[.78,-47],[.91,-17],[1,6]], .82);
    shore.forEach((y, x) => {
        box(x, y, 1, H - y, '#20244a');
        if (random() > .52) pine(x, y + 4, 4 + Math.pow(random(), 3) * 25, '#20244a','#443972');
    });
    for (const sign of [-1, 1]) {
        for (let i = 0; i < 43; i++) {
            const offset = Math.pow(random(), 1.55) * W * .145;
            pine(sign === 1 ? offset : W - offset, horizon + 41 + offset * .48, (32 + random() * 96) * (1 - offset / (W * .15)), '#191c3e', '#3d3161');
        }
    }
    // Dark silhouettes behind the legend.
    gradient(H - 29, 29, [[0,'#16193600'],[.69,'#14162de6'],[1,'#14162d']]);
    return {surface, sunX, sunY, horizon};
}
