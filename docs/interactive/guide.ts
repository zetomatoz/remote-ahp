'use strict';
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const all = <T extends HTMLElement = HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)];
const shapes: Record<string, string> = {
    github:'<path fill="currentColor" stroke="none" d="M12 .6a11.6 11.6 0 0 0-3.67 22.6c.58.11.8-.25.8-.56v-2.21c-3.25.71-3.94-1.38-3.94-1.38-.54-1.36-1.3-1.72-1.3-1.72-1.07-.73.08-.72.08-.72 1.18.08 1.8 1.2 1.8 1.2 1.04 1.8 2.74 1.28 3.41.98.1-.76.41-1.28.74-1.57-2.6-.29-5.33-1.3-5.33-5.75 0-1.28.45-2.33 1.2-3.15-.12-.29-.52-1.48.12-3.1 0 0 .98-.32 3.21 1.2a11.22 11.22 0 0 1 5.84 0c2.24-1.52 3.22-1.2 3.22-1.2.64 1.62.24 2.81.11 3.1.75.82 1.2 1.87 1.2 3.15 0 4.47-2.74 5.45-5.34 5.74.42.36.79 1.07.79 2.16v3.27c0 .31.21.68.8.56A11.6 11.6 0 0 0 12 .6Z"/>',
    external:'M5 19 19 5M6 5h13v13',
    play:'<path fill="currentColor" d="M6.5 4.8q0-2 2-1L20 11q1.6 1 0 2L8.5 20.2q-2 1-2-1Z"/>',
    pause:'<path stroke-width="4" d="M8 5v14M16 5v14"/>',
    left:'M20 12H4m7-7-7 7 7 7',
    right:'M4 12h16m-7-7 7 7-7 7',
    replay:'M3 4v6h6m-6 0a9 9 0 1 1 2 8',
    waves:'M3 12v2m4-7v10m5-14v18m5-13v8m4-5v2',
    still:'M3 12v2m4-4v7m5-3v7m0-18v4m5 1v4m4-1v2M3 3l18 18',
    expand:'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5',
    collapse:'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5',
    close:'M5 5 19 19M5 19 19 5',
    building:'M2 21h20M4 21V3h11v18m0-12h5v12M7.5 7h.1m3.5 0h.1m-3.7 4h.1m3.5 0h.1m-3.7 4h.1m3.5 0h.1',
    laptop:'M4 16V5h16v11M4 16h16l2 4H2Z',
    cube:'M2 7 12 2l10 5v10l-10 5-10-5ZM2 7l10 5 10-5M12 12v10',
    shield:'M12 2 3 6v5q0 7 9 11 9-4 9-11V6ZM8 12l3 3 5-6',
    sliders:'M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0m8 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    chevron:'m9 5 7 7-7 7',
    key:'M11 9a6 6 0 1 1 4 4L7 21H3v-4ZM16 7h.1',
    users:'M2 20v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M12.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 4q5 3 0 6m2 3q4 1 4 6',
    plug:'m8 9 7 7M11 12l4-4m-1 7 4-4m-8-1 4-4 6 6-4 4M3 21l4-4m1 1-2-2q-2-2 2-6l6 6q-4 4-6 2M21 3l-4 4',
    verified:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6',
    clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
    ban:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M6 6l12 12',
    switch:'M3 7h18m-4-4 4 4-4 4M21 17H3m4 4-4-4 4-4'
};
function icon(name: string) {
    const code = shapes[name];
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        (code.startsWith('<') ? code : '<path d="' + code + '"/>') + '</svg>';
}
all('[data-icon]').forEach(el => el.innerHTML = icon(el.dataset.icon!));
all('.checks li').forEach(el => el.insertAdjacentHTML('afterbegin','<i>' + icon('verified') + '</i>'));

const chapters: Record<string, string[][]> = {
    managed: [
        ['Overview','overview','Git runs in the sandbox.',
            'Managed Mode is the default. In Azure, APIM checks access and the ACA proxy adds your Git token. Repository data bypasses APIM and your laptop.'],
        ['Sign in','setup','Link your own Git identity.',
            'Sign in through VS Code or Azure CLI. A separate browser approval lets Azure API Management (APIM) use Credential Manager to obtain and renew your Azure DevOps tokens.'],
        ['Provision','create','Your workspace has an owner.',
            'APIM creates an Azure Container Apps (ACA) sandbox and records your verified Entra identity. Each developer can manage only their own sandbox in the shared group.'],
        ['Authorize','check','The proxy checks before sending.',
            'Git requests a clone. The ACA proxy sends request details to APIM, which checks the owner, repository, operation and time limit. Credential Manager supplies your personal token.'],
        ['Clone','clone','Code lands in /workspace.',
            'The proxy adds your token outside the sandbox. The sandbox clones the default branch through ACA. APIM closes the initial read window before Agent Host starts.'],
        ['Connect','bridge','The editor takes a separate route.',
            'Your local bridge connects VS Code to Agent Host over a secure WebSocket. Reconnect reuses the saved host key and gets a current Entra token. Git access stays closed.'],
        ['Pull & push','push','Open a short window for Git.',
            'Grant 15 minutes for fetch and pull, or 2 minutes for read and push. A running process can use that access even after you disconnect. Revoke it when you finish.']
    ],
    direct: [
        ['Overview','overview','Your laptop relays a single checkout.',
            'Direct Mode requires your explicit choice. For private Azure Repos, a single checkout passes through workstation memory into a dev container in ACA.'],
        ['Review','prepare','Approve one specific revision.',
            'The extension checks the Azure DevOps account and repository, then resolves the revision to a commit. You review the plan before creating any billable resources.'],
        ['Provision','setup','You create the sandbox.',
            'VS Code calls Azure Container Apps (ACA) using your management permissions. You can choose a workspace and dev container for this sandbox.'],
        ['Checkout','clone','A temporary relay transfers the data.',
            'A helper in the dev container makes a shallow fetch. Your workstation adds the Azure DevOps credential and streams the pinned commit back into the sandbox. No local clone is required.'],
        ['Edit','edit','The relay closes after checkout.',
            'Edit and commit inside the dev container. The checkout credential stays on your workstation, so this setup provides no continuing permission to pull or push.'],
        ['Reconnect','bridge','Reconnect without another checkout.',
            'The extension reuses the saved host key and obtains a current Entra token. Your editor talks to Agent Host through the local bridge. Git authentication isn’t needed.']
    ]
};
const parts: Record<string, string[]> = {
    workstation:['Your workstation','VS Code and the Remote AHP extension handle sign-in, provisioning, Git grants and the live agent session.','After setup, Git traffic bypasses this machine. Disconnecting closes your session and leaves any open grant in place.'],
    sandbox:['ACA sandbox','Azure Container Apps runs Agent Host and Git in your sandbox. Git runs as acadev and checks out your repository in /workspace.','The reference sandbox lasts one hour. If the platform enables Foundry, the bridge registers the approved model for Copilot CLI on connect and reconnect.'],
    gateway:['Azure API Management','Your platform team runs APIM as the Azure gateway. APIM creates the sandbox and decides which Git requests are allowed. Credential Manager holds your personal OAuth connection and refreshes tokens when possible.','APIM receives request details and returns an instruction to add the credential. Repository files and editor messages travel on separate paths.'],
    proxy:['ACA egress proxy','This proxy handles outgoing requests outside the sandbox. It authenticates to APIM with a managed identity and asks about each matching Git HTTP request.','Only an approved request gets the developer’s Authorization header. The proxy handles the token in memory. Code in the sandbox can use an open grant without seeing that token.'],
    repository:['Azure Repos','This is the private Git server. It receives a request authenticated as the developer. Azure DevOps still enforces repository permissions and branch rules.','The authenticated account recorded for a push is separate from the author name and email inside a commit.']
};
const directParts: Record<string, string[]> = {
    workstation:['Your workstation','The local provisioner uses your identity to access Azure Repos. It forwards one private Git checkout into the sandbox through an ACA management connection.','It streams the data in memory. A local working copy is unnecessary, but the workstation must stay connected for the transfer.'],
    sandbox:['ACA sandbox','A Docker dev container runs inside the ACA sandbox. A temporary helper receives a shallow checkout and verifies the approved commit.','The helper exits before project code runs. You keep a clean HTTPS origin without a reusable developer credential.']
};
const credentials = [
    ['Azure DevOps token','Credential Manager + ACA proxy','APIM uses a personal OAuth connection and checks the Azure DevOps account against the owner. The proxy injects the bearer outside the sandbox. Renewing a token never reopens Git access.'],
    ['Foundry access token','ACA proxy','The proxy adds your token or a dedicated managed identity token outside the sandbox. With delegated access, VS Code checks your connection before a new prompt. A slow renewal during an ongoing turn can still block a request. <a href="https://github.com/zetomatoz/remote-ahp/blob/main/docs/delegated-inference.md" target="_blank" rel="noopener">See the expiry tests</a>.'],
    ['Agent Host key','VS Code Secret Storage','The extension generates the key. APIM receives a hash for the sandbox gate. On connect, the bridge sends the key over the encrypted WebSocket upgrade. Keep connection URLs out of logs.'],
    ['ACA ingress token','Local bridge → ACA','The bridge asks your chosen sign-in provider for a current Entra token. ACA checks it before allowing the WebSocket upgrade. This token cannot open a Git window.'],
    ['Local connection token','Workstation only','The bridge generates a separate loopback token. Marketplace writes it in plain text to a temporary Agents profile, readable by other processes under your OS account. Insiders registers it in memory.']
];
$('#credential-list').innerHTML = credentials.map(([label,place,body],index) =>
    '<details name="secrets" ' + (!index ? 'open' : '') + '><summary>' + label + '<span>' + place + '</span></summary><p>' + body + '</p></details>').join('');
const stops = [
    [['shield','APIM'],['key','ACA proxy'],['cube','Azure Repos']],
    [['shield','Model identity'],['key','ACA proxy'],['building','Foundry']],
    [['laptop','VS Code'],['plug','Bridge'],['shield','Sandbox gate']],
    [['laptop','Sign-in provider'],['plug','Bridge'],['shield','ACA ingress']],
    [['plug','Local bridge'],['laptop','VS Code Agents']]
];
function secretPath(which: number) {
    $('#tokens .secret-path').innerHTML = stops[which].map(([shape,label]) =>
        '<div><i>' + icon(shape) + '</i>' + label + '</div>').join('<span aria-hidden="true">→</span>');
}
secretPath(0);
all<HTMLDetailsElement>('#credential-list details').forEach((item,i) => item.addEventListener('toggle',() => {
    if (item.open) {
        all<HTMLDetailsElement>('#credential-list details').forEach(other => { if (other !== item) other.open = false; });
        secretPath(i);
    } else if (!$('#credential-list details[open]')) $('#tokens .secret-path').replaceChildren();
}));

const narrow = matchMedia('(max-width:700px)');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const scene = createScene($<HTMLCanvasElement>('#world'),$('#pins'),showMachine);
let mode: string, index = 0, elapsed = 0, playing = false, pausedMotion = reduced.matches, ended = false;
let speed = 1, clock = 0, lastDraw = 0, loop = 0;
const duration = 10;
const current = () => chapters[mode][index];
const pad = (value: number) => String(value).padStart(2,'0');

function buttonIcon(selector: string, name: string, label: string) {
    const button = $(selector);
    button.firstElementChild!.innerHTML = icon(name);
    button.setAttribute('aria-label', label);
    button.title = label;
}
function switchMode(id: string) {
    if (mode === id) return;
    mode = id;
    all('.mode button').forEach(el => el.setAttribute('aria-pressed',String(el.id === mode)));
    scene.layout(mode,narrow.matches);
    $('.steps').replaceChildren(...chapters[mode].map(([label],i) => {
        const step = document.createElement('button');
        step.innerHTML = '<b></b><span>' + label + '</span>';
        step.setAttribute('aria-label','Step ' + (i+1) + ', ' + label);
        step.onclick = () => jump(i);
        return step;
    }));
    jump(0);
}
function playback(active: boolean) {
    playing = active;
    if (playing) {
        if (ended) jump(0,true);
        if (!reduced.matches && pausedMotion) setMotion(false);
    }
    buttonIcon('#play',active ? 'pause' : ended ? 'replay' : 'play',
        (active ? 'Pause' : ended ? 'Replay' : 'Play') + ' walkthrough');
    animateLoop();
}
function jump(number: number, auto = false) {
    if (number < 0 || number >= chapters[mode].length) return;
    ended = false;
    index = number;
    elapsed = 0;
    const [,phase,title,copy] = current();
    const provisioning = ['prepare','setup','create'].includes(phase);
    $('#policy-label').lastChild!.textContent = provisioning ? 'Setup' : 'Authorization';
    $('#policy-label').hidden = !provisioning && (mode === 'direct' || phase === 'bridge');
    $('#git-label').hidden = provisioning || ['edit','bridge'].includes(phase);
    $('#ahp-label').hidden = !(['edit','bridge'].includes(phase) || (mode === 'managed' && phase === 'overview'));
    const steps = all('.steps button');
    steps.forEach((s,i) => {
        if (index === i) s.setAttribute('aria-current','step');
        else s.removeAttribute('aria-current');
        s.classList.toggle('done',i < index);
        s.style.removeProperty('--progress');
    });
    $('#step-count').textContent = pad(number+1) + ' / ' + pad(steps.length);
    $('#step-title').textContent = title;
    $('#summary').textContent = copy;
    $<HTMLButtonElement>('#next').disabled = index === steps.length-1;
    $<HTMLButtonElement>('#prev').disabled = index === 0;
    scene.render(clock,phase);
    if (!auto) playback(false);
    progress();
}
function progress() {
    const pct = playing || elapsed ? (elapsed / duration * 100) : 100;
    $('.steps [aria-current]').style.setProperty('--progress', pct + '%');
}
function setMotion(paused: boolean) {
    pausedMotion = paused;
    buttonIcon('#motion',paused ? 'still':'waves',paused ? 'Resume scene motion':'Pause scene motion');
    $('#motion').setAttribute('aria-pressed',String(paused));
    animateLoop();
}

let visible = true;
function animateLoop() {
    if (!visible || document.hidden || $<HTMLDialogElement>('#detail').open || (pausedMotion && !playing)) {
        cancelAnimationFrame(loop);
        loop = lastDraw = 0;
    } else if (!loop) loop = requestAnimationFrame(tick);
}
function tick(now: number) {
    loop = requestAnimationFrame(tick);
    if (lastDraw && now - lastDraw < 1000 / 30 - 1) return;
    const delta = lastDraw ? Math.min((now-lastDraw)/1000,.15) : 0;
    lastDraw = now;
    if (playing) {
        elapsed += delta * speed;
        if (elapsed >= duration) {
            if (index < chapters[mode].length-1) jump(index+1,true);
            else {
                ended = true;
                elapsed = duration;
                playback(false);
            }
        }
        progress();
    }
    if (!pausedMotion) {
        clock += delta * speed;
        scene.render(clock);
    }
}
function showMachine(id: string) {
    const [title,text,note] = (mode === 'direct' && directParts[id]) || parts[id];
    $('#detail-title').textContent = title;
    $('#detail-text').textContent = text;
    $('#detail-note').textContent = note;
    const ctx = $<HTMLCanvasElement>('#portrait').getContext('2d')!;
    ctx.clearRect(0,0,96,88);
    ctx.save();
    ctx.translate(48,44);
    drawMachine(ctx,id,0);
    ctx.restore();
    $<HTMLDialogElement>('#detail').showModal();
    animateLoop();
}
$('#close').onclick = () => $<HTMLDialogElement>('#detail').close();
$<HTMLDialogElement>('#detail').addEventListener('close',animateLoop);
$<HTMLDialogElement>('#detail').addEventListener('click',event => {
    const rect = $<HTMLDialogElement>('#detail').getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) $<HTMLDialogElement>('#detail').close();
});
$('#expand').onclick = () => {
    const on = document.body.classList.toggle('expanded');
    for (const selector of ['header','.title-row','#deep-dives','#trade-offs','footer','.skip']) $(selector).inert = on;
    buttonIcon('#expand',on ? 'collapse':'expand',on ? 'Restore page':'Expand walkthrough');
    if (!on) $('#expand').focus({preventScroll:true});
};
$('#play').onclick = () => {
    if (playing) {
        playback(false);
        setMotion(true);
    } else playback(true);
};
$('#motion').onclick = () => setMotion(!pausedMotion);
$('#prev').onclick = () => jump(index-1);
$('#next').onclick = () => jump(index+1);
$('.speed').onclick = () => {
    speed = speed === 1 ? 1.5 : speed === 1.5 ? 2 : speed === 2 ? .75 : 1;
    $('.speed').textContent = speed + '×';
    $('.speed').setAttribute('aria-label','Playback speed, ' + speed + ' times');
};
all('.mode button').forEach(btn => btn.onclick = () => switchMode(btn.id));
document.addEventListener('keydown', e => {
    if ($<HTMLDialogElement>('#detail').open || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'Escape' && document.body.classList.contains('expanded')) $('#expand').click();
    if (!visible || !(e.target === document.body || $('#player').contains(e.target as Node))) return;
    if (e.key === 'ArrowLeft') jump(index-1);
    if (e.key === 'ArrowRight') jump(index+1);
    if (e.code === 'Space' && e.target === document.body) {
        e.preventDefault();
        $('#play').click();
    }
});
switchMode('managed');
setMotion(pausedMotion);
narrow.addEventListener('change',() => scene.layout(mode,narrow.matches));
reduced.addEventListener('change',() => setMotion(reduced.matches));
document.addEventListener('visibilitychange',animateLoop);
new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    animateLoop();
}).observe($('#player'));

all('.topics button').forEach(btn => btn.onclick = () => {
    all('.topics button').forEach(item => item.setAttribute('aria-pressed',String(item === btn)));
    all('.topic section').forEach(el => el.hidden = el.id !== btn.dataset.topic);
});
$('#cross').onclick = () => {
    $('#denied').textContent = 'Denied · owner mismatch';
    if (!reduced.matches) $('.isolation').animate([{transform:'translateX(4px)'},{transform:'translateX(-4px)'},{transform:'none'}],{duration:160,iterations:2});
};

// The time-window simulation never opens a real connection.
let grant = 'closed', online = true, reason = '', tokenExpired = false;
function simulate() {
    const closed = grant === 'closed';
    $('#online').setAttribute('aria-checked',String(online));
    $('#online span:last-child').textContent = online ? 'Connected' : 'Disconnected';
    all<HTMLButtonElement>('#permissions button').forEach(btn => {
        btn.setAttribute('aria-pressed',String(btn.dataset.grant === grant));
        btn.disabled = !online;
    });
    $<HTMLButtonElement>('#expire').disabled = closed;
    $<HTMLButtonElement>('#revoke').disabled = !online || closed;
    all('.matrix strong').forEach((el,i) => {
        const yes = [true, !closed, grant === 'write'][i];
        el.classList.toggle('yes',yes);
        el.innerHTML = '<i>' + icon(yes ? 'verified':'ban') + '</i>' + (yes ? 'Allowed' : 'Blocked');
    });
    let message = closed ?
        (reason || 'Git access starts closed after the initial clone.') + ' A commit only changes the checkout inside the sandbox.' :
        grant === 'read' ? 'For 15 minutes the sandbox can fetch and pull. A push is blocked.' :
        'For 2 minutes the sandbox can read and push as you. Azure Repos still checks your permissions.';
    if (!online) message = closed ?
        (reason || 'The workstation is offline.') + ' Git access is closed. Reconnect to grant access again.' :
        'Your editor is disconnected. A process already running in the sandbox can still ' +
        (grant === 'read' ? 'fetch or pull' : 'pull or push') + ' until the deadline. Reconnect to revoke early.';
    if (tokenExpired) message = closed ?
        'The OAuth token expired. Git is still closed. A fresh token alone cannot grant access.' :
        'On the next permitted request, Credential Manager can refresh the expired token using your linked account. The grant keeps its original deadline. If renewal fails, access stops.';
    $('#outcome').textContent = message;
    $<HTMLButtonElement>('#renew').disabled = tokenExpired;
}
all('[data-grant]').forEach(btn => btn.onclick = () => {
    grant = btn.dataset.grant!;
    tokenExpired = false;
    reason = grant === 'closed' ? 'Git access is closed.' : '';
    simulate();
});
$('#online').onclick = () => { online = !online; tokenExpired = false; simulate(); };
$('#renew').onclick = () => { tokenExpired = true; simulate(); };
$('#expire').onclick = () => { reason='The grant expired. OAuth renewal cannot reopen it.'; tokenExpired = false; grant='closed'; simulate(); };
$('#revoke').onclick = () => { reason='Access revoked. The personal OAuth connection remains linked.'; tokenExpired = false; grant='closed'; simulate(); };
simulate();
