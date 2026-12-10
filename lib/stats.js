'use strict';
/**
 * The statistics of the public page: page calls, visitors, live views and downloads per day.
 *
 * The web extension (stats-web.js) sends sums every few seconds. They are kept in the file
 * `private/stats.json` of the instance, which is readable for the administrator only, and shown in the
 * settings of the instance as a report.
 */

const STATS_DIR = 'private';
const STATS_FILE = `${STATS_DIR}/stats.json`;
/** rw-------: the statistics are for the administrator, not for the visitors of the page */
const PRIVATE_FILE_MODE = 0x600;
const KEEP_DAYS = 800;
const SAVE_DELAY_MS = 60000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Za-z0-9._-]{1,120}$/;

class Stats {
    /** @param {any} adapter */
    constructor(adapter) {
        this.adapter = adapter;
        this.data = { since: '', days: {} };
        this.saveTimer = null;
        this.loaded = false;
    }

    async load() {
        try {
            const file = await this.adapter.readFileAsync(this.adapter.namespace, STATS_FILE);
            const data = JSON.parse(String(file.file));
            if (data && typeof data.days === 'object') {
                this.data = { since: data.since || '', days: data.days };
            }
        } catch {
            // no statistics yet
        }
        this.loaded = true;
    }

    /**
     * Adds the sums of the web extension
     *
     * @param {Record<string, {open?: number, visitors?: number, views?: Record<string, number>, downloads?: Record<string, number>}>} days
     */
    add(days) {
        if (!days || typeof days !== 'object') {
            return;
        }
        for (const [day, sums] of Object.entries(days)) {
            if (!DAY.test(day) || !sums || typeof sums !== 'object') {
                continue;
            }
            const target = (this.data.days[day] = this.data.days[day] || { open: 0, visitors: 0, views: {}, downloads: {} });
            target.open += count(sums.open);
            target.visitors += count(sums.visitors);
            for (const kind of ['views', 'downloads']) {
                for (const [id, value] of Object.entries(sums[kind] || {})) {
                    if (ID.test(id)) {
                        target[kind][id] = (target[kind][id] || 0) + count(value);
                    }
                }
            }
            if (!this.data.since || day < this.data.since) {
                this.data.since = day;
            }
        }
        this.scheduleSave();
    }

    scheduleSave() {
        if (!this.saveTimer) {
            this.saveTimer = this.adapter.setTimeout(() => {
                this.saveTimer = null;
                this.save().catch(error => this.adapter.log.warn(`Cannot save the statistics: ${error.message}`));
            }, SAVE_DELAY_MS);
        }
    }

    async save() {
        if (!this.loaded) {
            return;
        }
        const days = Object.keys(this.data.days).sort();
        for (const day of days.slice(0, Math.max(0, days.length - KEEP_DAYS))) {
            delete this.data.days[day];
        }
        await this.adapter.writeFileAsync(this.adapter.namespace, STATS_FILE, JSON.stringify(this.data));
        await this.adapter.chmodFileAsync(this.adapter.namespace, STATS_FILE, { mode: PRIVATE_FILE_MODE });
    }

    /** Saves at once, e.g. when the instance stops */
    async flush() {
        if (this.saveTimer) {
            this.adapter.clearTimeout(this.saveTimer);
            this.saveTimer = null;
            await this.save();
        }
    }

    /**
     * The report for the settings: a complete HTML page as data URL for the iframe of `iframeSendTo`
     *
     * @param {any} page the description of the page (config.json)
     * @param {string} language
     */
    report(page, language) {
        const demos = [];
        for (const section of page?.sections || []) {
            for (const demo of section.demos || []) {
                demos.push({ id: demo.id, title: demo.title, section: section.title, files: filesOf(demo) });
            }
        }
        const html = reportHtml({ stats: this.data, demos, language: language === 'de' ? 'de' : 'en' });
        return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
    }
}

function count(value) {
    const number = Math.round(Number(value));
    return Number.isFinite(number) && number > 0 ? Math.min(number, 1e6) : 0;
}

/** The files that belong to a demo, as the page offers them for download (see setupProject() in app.js) */
function filesOf(demo) {
    const files = [];
    const url = demo.live?.url || '';
    if (demo.download?.url) {
        files.push(decodeURIComponent(demo.download.url.split('/').pop().split(/[?#]/)[0]));
    }
    if (demo.type === 'custom' && /\/home3d\/(index\.html)?(\?|#|$)/.test(url)) {
        const plan = /[?&]plan=([\w-]+)/.exec(url)?.[1];
        const name = plan && plan !== 'main' ? `3d-home-familie-mueller-${plan}` : '3d-home-familie-mueller';
        files.push(`${name}.json`, '3d-home-familie-mueller-datenpunkte.json');
    } else if (demo.type === 'vis-2') {
        const project = /\?([^#&]+)/.exec(url)?.[1];
        if (project) {
            const name = decodeURIComponent(project);
            files.push(`${name}.zip`, `${name}-datenpunkte.json`);
        }
    }
    return [...new Set(files)];
}

const TEXTS = {
    de: {
        range: 'Zeitraum',
        r7: '7 Tage',
        r30: '30 Tage',
        r90: '90 Tage',
        r365: '1 Jahr',
        all: 'Alles',
        opens: 'Seitenaufrufe',
        visitors: 'Besucher',
        views: 'Live-Ansichten',
        downloads: 'Downloads',
        today: 'heute',
        perDay: 'Pro Tag',
        demo: 'Demo',
        files: 'Dateien',
        other: 'Weitere Dateien',
        empty: 'Noch keine Zahlen. Gezählt wird, sobald jemand die Seite öffnet.',
        since: 'Gezählt seit',
        note: 'Besucher: verschiedene Browser pro Tag, ohne Cookies ermittelt. Über mehrere Tage summiert zählt ein Besucher an jedem Tag einmal. Suchmaschinen und Testbrowser werden nicht gezählt.',
        unknown: 'nicht mehr auf der Seite',
    },
    en: {
        range: 'Period',
        r7: '7 days',
        r30: '30 days',
        r90: '90 days',
        r365: '1 year',
        all: 'All',
        opens: 'Page calls',
        visitors: 'Visitors',
        views: 'Live views',
        downloads: 'Downloads',
        today: 'today',
        perDay: 'Per day',
        demo: 'Demo',
        files: 'Files',
        other: 'Other files',
        empty: 'No numbers yet. Counting starts as soon as somebody opens the page.',
        since: 'Counted since',
        note: 'Visitors: different browsers per day, found without cookies. Summed over several days a visitor counts once on every day. Search engines and test browsers are not counted.',
        unknown: 'no longer on the page',
    },
};

/** The page of the report. All numbers are in it, the period is chosen in the browser. */
function reportHtml(input) {
    const t = TEXTS[input.language];
    const json = JSON.stringify({ ...input, t }).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="${input.language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1f2933;--muted:#66788a;--line:#e3e8ee;--card:#f6f8fa;--a:#1e88e5;--b:#43a047;--c:#fb8c00;--d:#8e24aa}
@media (prefers-color-scheme:dark){:root{--bg:#1e1e1e;--fg:#e6e9ed;--muted:#9aa5b1;--line:#333a42;--card:#262b31}}
*{box-sizing:border-box}body{margin:0;padding:16px 20px;background:var(--bg);color:var(--fg);font:14px/1.45 Roboto,system-ui,-apple-system,"Segoe UI",sans-serif}
.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:16px}
.bar b{margin-right:4px}button{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:16px;padding:4px 12px;cursor:pointer}
button[aria-pressed=true]{background:var(--a);border-color:var(--a);color:#fff}.since{margin-left:auto;color:var(--muted)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:20px}
.tile{background:var(--card);border-radius:10px;padding:12px 14px;border-left:4px solid var(--k)}.tile .n{font-size:28px;font-weight:600}.tile .l{color:var(--muted)}.tile .s{color:var(--muted);font-size:12px}
h2{font-size:15px;margin:22px 0 8px}svg{display:block;width:100%;height:auto}.legend{display:flex;gap:16px;color:var(--muted);font-size:12px;margin-top:4px}.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}th.n,td.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
th{color:var(--muted);font-weight:500}td small{color:var(--muted)}.meter{height:6px;border-radius:3px;background:var(--a);opacity:.75;margin-top:4px}
.note,.empty{color:var(--muted);font-size:12px;margin-top:16px}.empty{font-size:14px;padding:24px 0}
</style></head><body><div id="app"></div>
<script>
const D=${json};const t=D.t;const L=D.language;let range=30;
const tr=v=>typeof v==='string'?v:(v&&(v[L]||v.en||v.de))||'';
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmt=n=>n.toLocaleString(L==='de'?'de-DE':'en-US');
function dayList(){const all=Object.keys(D.stats.days).sort();if(!all.length)return[];const last=new Date(all[all.length-1]+'T12:00:00Z');const end=new Date();end.setUTCHours(12,0,0,0);const to=last>end?last:end;
 let from=range?new Date(to.getTime()-(range-1)*864e5):new Date(all[0]+'T12:00:00Z');const out=[];for(let d=new Date(from);d<=to;d=new Date(d.getTime()+864e5))out.push(d.toISOString().slice(0,10));return out;}
function render(){const days=dayList();const app=document.getElementById('app');
 const ranges=[[7,t.r7],[30,t.r30],[90,t.r90],[365,t.r365],[0,t.all]];
 let h='<div class="bar"><b>'+esc(t.range)+'</b>'+ranges.map(([v,l])=>'<button data-r="'+v+'" aria-pressed="'+(v===range)+'">'+esc(l)+'</button>').join('')+(D.stats.since?'<span class="since">'+esc(t.since)+' '+new Date(D.stats.since+'T12:00:00Z').toLocaleDateString(L==='de'?'de-DE':'en-US')+'</span>':'')+'</div>';
 if(!Object.keys(D.stats.days).length){app.innerHTML=h+'<div class="empty">'+esc(t.empty)+'</div>';bind();return;}
 const sum={open:0,visitors:0,views:{},downloads:{}};
 for(const d of days){const s=D.stats.days[d];if(!s)continue;sum.open+=s.open||0;sum.visitors+=s.visitors||0;for(const k of['views','downloads'])for(const[i,n]of Object.entries(s[k]||{}))sum[k][i]=(sum[k][i]||0)+n;}
 const total=o=>Object.values(o).reduce((a,b)=>a+b,0);const today=D.stats.days[days[days.length-1]]||{};
 const tile=(n,l,s,k)=>'<div class="tile" style="--k:var(--'+k+')"><div class="n">'+fmt(n)+'</div><div class="l">'+esc(l)+'</div><div class="s">'+esc(t.today)+': '+fmt(s)+'</div></div>';
 h+='<div class="tiles">'+tile(sum.open,t.opens,today.open||0,'a')+tile(sum.visitors,t.visitors,today.visitors||0,'b')+tile(total(sum.views),t.views,total(today.views||{}),'c')+tile(total(sum.downloads),t.downloads,total(today.downloads||{}),'d')+'</div>';
 h+='<h2>'+esc(t.perDay)+'</h2>'+chart(days);
 const rows=D.demos.map(d=>({d,v:sum.views[d.id]||0,f:d.files.map(f=>[f,sum.downloads[f]||0])})).map(r=>({...r,dl:r.f.reduce((a,[,n])=>a+n,0)}));
 const known=new Set(D.demos.flatMap(d=>d.files));const ids=new Set(D.demos.map(d=>d.id));
 for(const[id,v]of Object.entries(sum.views))if(!ids.has(id))rows.push({d:{id,title:id,section:t.unknown,files:[]},v,f:[],dl:0});
 rows.sort((a,b)=>b.v-a.v||b.dl-a.dl);const max=Math.max(1,...rows.map(r=>r.v));
 h+='<h2>'+esc(t.views)+' / '+esc(t.downloads)+'</h2><table><thead><tr><th>'+esc(t.demo)+'</th><th class="n">'+esc(t.views)+'</th><th class="n">'+esc(t.downloads)+'</th><th>'+esc(t.files)+'</th></tr></thead><tbody>';
 for(const r of rows)h+='<tr><td>'+esc(tr(r.d.title))+'<br><small>'+esc(tr(r.d.section))+'</small><div class="meter" style="width:'+(r.v/max*100).toFixed(1)+'%"></div></td><td class="n">'+fmt(r.v)+'</td><td class="n">'+fmt(r.dl)+'</td><td><small>'+r.f.map(([f,n])=>esc(f)+': '+fmt(n)).join('<br>')+'</small></td></tr>';
 h+='</tbody></table>';
 const other=Object.entries(sum.downloads).filter(([f])=>!known.has(f)).sort((a,b)=>b[1]-a[1]);
 if(other.length)h+='<h2>'+esc(t.other)+'</h2><table><tbody>'+other.map(([f,n])=>'<tr><td>'+esc(f)+'</td><td class="n">'+fmt(n)+'</td></tr>').join('')+'</tbody></table>';
 h+='<div class="note">'+esc(t.note)+'</div>';app.innerHTML=h;bind();}
function chart(days){const W=900,H=220,P=34,B=22;const val=d=>{const s=D.stats.days[d]||{};return{o:s.open||0,v:s.visitors||0,l:Object.values(s.views||{}).reduce((a,b)=>a+b,0)}};
 const vals=days.map(val);const max=Math.max(1,...vals.map(x=>Math.max(x.o,x.l)));const step=(W-P-8)/Math.max(1,days.length);const y=v=>H-B-(v/max)*(H-B-10);
 let s='<svg viewBox="0 0 '+W+' '+H+'" role="img">';
 for(let i=0;i<=4;i++){const v=Math.round(max*i/4);const yy=y(v);s+='<line x1="'+P+'" x2="'+W+'" y1="'+yy+'" y2="'+yy+'" stroke="var(--line)"/><text x="'+(P-6)+'" y="'+(yy+4)+'" text-anchor="end" font-size="11" fill="var(--muted)">'+fmt(v)+'</text>';}
 const bw=Math.max(1,step*0.7);vals.forEach((x,i)=>{const xx=P+i*step+(step-bw)/2;s+='<rect x="'+xx.toFixed(1)+'" y="'+y(x.o).toFixed(1)+'" width="'+bw.toFixed(1)+'" height="'+(H-B-y(x.o)).toFixed(1)+'" rx="2" fill="var(--a)" opacity=".85"><title>'+days[i]+': '+t.opens+' '+x.o+', '+t.visitors+' '+x.v+', '+t.views+' '+x.l+'</title></rect>';});
 const line=(k,c)=>'<polyline fill="none" stroke="var(--'+c+')" stroke-width="2" points="'+vals.map((x,i)=>(P+i*step+step/2).toFixed(1)+','+y(x[k]).toFixed(1)).join(' ')+'"/>';
 s+=line('v','b')+line('l','c');const every=Math.ceil(days.length/10);
 days.forEach((d,i)=>{if(i%every===0||i===days.length-1)s+='<text x="'+(P+i*step+step/2)+'" y="'+(H-6)+'" text-anchor="middle" font-size="11" fill="var(--muted)">'+d.slice(8,10)+'.'+d.slice(5,7)+'.</text>';});
 return s+'</svg><div class="legend"><span><i style="background:var(--a)"></i>'+esc(t.opens)+'</span><span><i style="background:var(--b)"></i>'+esc(t.visitors)+'</span><span><i style="background:var(--c)"></i>'+esc(t.views)+'</span></div>';}
function bind(){document.querySelectorAll('[data-r]').forEach(b=>b.onclick=()=>{range=Number(b.dataset.r);render();})}
render();
</script></body></html>`;
}

module.exports = { Stats, STATS_DIR, filesOf };
