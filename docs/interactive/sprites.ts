/* Each machine has a 96 x 88 pixel sprite sheet cell with its port at (48, 44). */
function drawMachine(ctx: CanvasRenderingContext2D, name: string, t: number) {
    const ink = '#161833', blue = '#304578', white = '#fff7d5';
    const cyan = '#5dfaff', ice = '#cffdff', amber = '#ffe598';
    const r = (x: number, y: number, w: number, h: number, c: string) => {
        ctx.fillStyle = c;
        ctx.fillRect(Math.round(x), Math.round(y), w, h);
    };
    // Rasterise polygons by scanline to keep diagonal edges on the grid.
    function poly(points: number[][], c: string) {
        const lines = points.map(p => p[1]);
        const first = Math.min(...lines), last = Math.max(...lines);
        for (let y = first; y < last; y++) {
            const xs = [];
            for (let i = 0; i < points.length; i++) {
                const [a, b] = points[i], [x, z] = points[(i + 1) % points.length];
                if (Math.min(b, z) <= y && y < Math.max(b, z)) xs.push(Math.round(a + (x - a) * (y - b + .5) / (z - b)));
            }
            xs.sort((a, b) => a - b);
            for (let i = 0; i < xs.length; i += 2) r(xs[i], y, xs[i + 1] - xs[i], 1, c);
        }
    }
    function bevel(x: number, y: number, w: number, h: number, c: string, radius = 2) {
        r(x + radius, y, w - 2 * radius, h, c);
        r(x, y + radius, w, h - 2 * radius, c);
        if (radius > 1) r(x + 1, y + 1, w - 2, h - 2, c);
    }
    function pad(size: number, color: string) {
        const x = -size, w = size * 2;
        bevel(x, 22, w, 12, ink, 3);
        bevel(x + 2, 22, w - 4, 8, '#4c5484');
        r(x + 4, 30, w - 8, 1, '#2f345f');
        r(x + 5, 27, w - 10, 2, ink);
        r(x + 7, 27, 6, 1, color);
        r(-x - 13, 27, 6, 1, color);
        poly([[x,23],[x+7,15],[-x-7,15],[-x,23],[-x,26],[x,26]], ink);
        poly([[x+3,23],[x+9,17],[-x-9,17],[-x-3,23]], '#888bb3');
        r(x + 3, 23, w - 6, 1, '#c7b8cd');
        r(x + 6, 22, w - 12, 1, '#777796');
        for (let a = 0; a < 3; a++) r(-4 + a * 3, 28, 2, 1, (Math.floor(t * 1.5) + a) % 3 ? color : blue);
    }
    function terminal(x: number, y: number) {
        for (let i = 0; i <= 4; i++) {
            r(x + i * 1.25, y + i, 3, 2, white);
            r(x + i * 1.25, y + 8 - i, 3, 2, white);
        }
        if (Math.cos(t * 4) > -.55) r(x + 10, y + 8, 7, 2, white);
    }
    function workstation() {
        pad(41, '#68ebff');
        // Retro portable computer with a curved screen and a small coffee cup.
        bevel(-31,-27,53,40,ink,4);
        bevel(-29,-25,49,36,'#8891b0',3);
        bevel(-29,-25,49,32,'#fef0cf',3);
        r(-25,-24,40,1,white);
        r(-28,-22,2,28,'#ffdcaf');
        r(16,-22,3,30,'#dba698');
        bevel(-26,-22,43,29,ink,3);
        bevel(-24,-20,39,25,'#396292',2);
        bevel(-23,-19,37,23,'#173969');
        r(-21,-18,33,1,'#204a7a');
        poly([[-22,-17],[-7,-17],[-21,-3],[-22,-3]],'#215180');
        r(-21,1,33,1,'#265480');
        terminal(-13,-13);
        r(-24,8,26,1,'#eed4b0');
        r(10,8,4,2,blue);
        r(11,8,2,1,cyan);
        poly([[-31,11],[21,11],[27,20],[27,23],[-37,23],[-37,20]],ink);
        poly([[-29,12],[19,12],[24,20],[-34,20]],'#f9dec0');
        for (let i = 0; i < 3; i++) {
            for (let j = 0; j < 10; j++) r(-24 - i + j * (4 + i * .18), 13 + i * 2, 3, 1, '#4b4565');
        }
        r(-12,19,15,1,'#9988a0');
        r(-34,20,58,1,'#ac9bb0');
        r(34,9,6,8,ink);
        r(35,11,3,4,'#f18b5f');
        bevel(22,6,15,15,ink);
        r(24,8,11,11,'#d76b55');
        r(24,9,8,10,'#ffbe72');
        r(24,8,11,1,white);
        r(25,10,2,7,white);
        for (let i = 0; i < 3; i++) {
            const y = (t * 6 + i * 4) % 12;
            r(28 + Math.sin(y * .62) * 1.4, 3 - y, 2, 3, '#fff8deb0');
        }
    }
    function sandbox() {
        pad(37, cyan);
        bevel(-28,11,56,10,ink);
        r(-26,13,52,6,'#285588');
        r(-25,13,50,2,'#5cc8da');
        for (let i = 0; i < 12; i++) r(-23 + i * 4,16,2,2,ink);
        const dy = Math.round(Math.sin(t * 1.8) * 1.25);
        ctx.save();
        ctx.translate(0,dy);
        const hex = (s: number,y: number) => [[0,y-s/2],[s,y],[s,y+s],[0,y+s*1.5],[-s,y+s],[-s,y]];
        poly(hex(28,-21),ink);
        poly([[0,-32],[25,-20],[0,-7],[-25,-20]],'#9dffff');
        poly([[0,-29],[19,-20],[0,-11],[-19,-20]],'#32cce2');
        poly([[0,-26],[15,-19],[0,-12],[-15,-19]],'#288ed0');
        poly([[0,-26],[15,-19],[0,-20]],'#155498');
        poly([[0,-20],[11,-17],[0,-12],[-11,-17]],'#65efff');
        poly([[-25,-18],[-1,-6],[-1,18],[-25,6]],'#268cce');
        poly([[-23,-14],[-3,-4],[-3,15],[-23,5]],'#2358ac');
        poly([[-21,-11],[-5,-3],[-5,12],[-21,4]],'#2571be');
        poly([[1,-6],[25,-18],[25,6],[1,18]],'#1e53a0');
        poly([[3,-4],[23,-14],[23,5],[3,15]],'#203675');
        poly([[4,-3],[21,-11],[21,4],[4,12]],'#27539c');
        for (let i = 0; i < 23; i++) {
            r(-24+i,-18+i/2,1,2,ice);
            r(2+i,-7-i/2,1,2,cyan);
            r(-24+i,5+i/2,1,1,cyan);
            r(2+i,16-i/2,1,1,'#42a8ee');
        }
        r(-1,-6,2,24,cyan);
        r(-25,-18,2,23,cyan);
        r(23,-18,2,23,'#67dbf8');
        for (let i = 0; i < 5; i++) {
            r(-19+i,-6+i*1.5,3,2,ice);
            r(-19+i,3-i*.6,3,2,ice);
            r(-12+i,5+i*.5,1,2,ice);
            r(8+i*2,4-i,1,3,'#56dcef');
        }
        r(-3,-7,6,2,ice);
        ctx.restore();
        for (let i = 0; i < 8; i++) {
            const v = (i * 7 + t * 8) % 34;
            r((i % 2 ? 1 : -1) * (13 + (i * 5) % 19), -8 - v, 2, 2, v > 26 ? '#fff6dc80' : ice);
        }
    }
    function repository() {
        pad(36, '#ff9b60');
        // Bound volumes and a white branch glyph.
        bevel(-26,-14,55,36,ink,3);
        for (let i = 0; i < 3; i++) {
            const x = -21 + i * 3, y = -31 + i * 6;
            bevel(x,y,44,37,ink,2);
            bevel(x+2,y+2,40,32,'#c13942',1);
            r(x+3,y+2,36,2,'#ffb264');
            r(x+5,y+4,32,3,'#ffd6a1');
            r(x+6,y+5,30,1,'#cc8679');
        }
        poly([[-30,-23],[-11,-23],[-6,-18],[24,-18],[28,-14],[28,19],[25,22],[-26,22],[-30,18]],ink);
        poly([[-28,-21],[-12,-21],[-7,-16],[23,-16],[26,-13],[26,18],[24,20],[-25,20],[-28,17]],'#a52b46');
        poly([[-28,-21],[-12,-21],[-7,-16],[20,-16],[22,-14],[22,15],[20,18],[-26,18],[-28,16]],'#f05137');
        r(-26,-20,14,2,'#ff9458');
        r(-24,-15,44,2,'#ffad67');
        r(-27,-16,2,31,'#ff884c');
        poly([[-24,-12],[11,-12],[-19,17],[-24,17]],'#ff613c');
        r(-10,-6,3,17,white);
        r(5,-6,3,6,white);
        for (let i = 0; i < 6; i++) r(4-i*2,-1+i,3,3,white);
        for (const [x,y] of [[-9,-6],[6,-6],[-9,10]]) {
            bevel(x-3,y-3,8,8,white);
            r(x-1,y-1,4,4,'#e94d34');
        }
        r(-24,18,44,1,'#dd3840');
        r(17,12,2,2,'#ffbd68');
    }
    function proxy() {
        pad(24, amber);
        bevel(-19,-14,38,34,ink,3);
        bevel(-17,-12,34,28,'#53598b');
        bevel(-14,-11,28,29,ink);
        bevel(-11,-7,22,23,'#81445e');
        for (let i = 0; i < 4; i++) r(-10,-5+i*6,20,1,'#ffb65c70');
        for (const x of [-20,10]) {
            bevel(x,-11,11,32,ink);
            r(x+2,-9,7,28,'#cb6448');
            r(x+2,-8,5,25,'#ffae45');
            r(x+2,-7,2,18,amber);
            r(x,-3,10,2,ink);
            r(x,12,10,2,ink);
            r(x+3,14,4,2,white);
        }
        bevel(-22,-19,44,13,ink,3);
        r(-19,-17,38,8,'#fc8e37');
        r(-17,-17,34,2,amber);
        r(-15,-14,30,5,ink);
        for (let i = 0; i < 7; i++) r(-13+i*4,-13,3,2,Math.floor(t*6)%7 === i ? white : '#ffa843');
        for (let i = 0; i < 5; i++) {
            r(i-3,-3+i,3,2,white);
            r(i-3,5-i,3,2,white);
        }
    }
    function gateway() {
        ctx.translate(0, Math.round(1.5 * Math.sin(t * 1.8 + 1)));
        // Gold shield and a padlock at the policy decision point.
        function shield(size: number, c: string) {
            poly([[0,-size-2],[size,-size+5],[size,0],[size-3,size-7],[0,size+3],[3-size,size-7],[-size,0],[-size,-size+5]],c);
        }
        shield(20,ink);
        shield(18,'#ce553a');
        shield(16,'#ffbe38');
        shield(14,'#fff2a0');
        shield(12,'#ff9e2d');
        poly([[0,-12],[11,-7],[11,0],[8,6],[0,12]],'#f77722');
        bevel(-6,-9,12,14,ink,3);
        bevel(-3,-6,6,7,'#ffcf57');
        bevel(-8,-2,16,10,ink);
        r(-1,1,2,4,white);
        for (const x of [-27,26]) {
            const a = Math.sin(t*3+x) > 0 ? 2 : 1;
            const y = x === 26 ? -10 : 6;
            r(x-a,y,2*a+1,1,white);
            r(x,y-a,1,2*a+1,white);
        }
    }
    ({workstation, sandbox, proxy, gateway, repository} as Record<string, () => void>)[name]();
}
