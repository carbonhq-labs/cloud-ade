import rows from "./handoff/checks.json";

export const csv = [["Area", "Check", "Result", "Detail"], ...rows].map(row =>
  row.map(s => '"' + s.replaceAll('"', '""') + '"').join(",")).join("\r\n");

export const report = `<!doctype html>
<html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
*{box-sizing:border-box}
body{font:13px/1.45 system-ui;color:var(--foreground,#262626);padding:14px;margin:0}
header,button{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
button{color:inherit;font:inherit;cursor:pointer;background:transparent;border:0;border-radius:8px;padding:5px 8px}
button:hover,button[aria-pressed=true]{background:color-mix(in srgb,currentColor 9%,transparent)}
button::before{content:"";height:8px;width:8px;border-radius:99px;background:var(--color)}
.pass{--color:#37b680}.skipped{--color:#e4a449}.all{--color:#8992a2}
section{margin-top:12px;max-height:202px;overflow:auto}
article{display:grid;grid-template-columns:1fr auto;gap:4px 12px;border-top:1px solid var(--border,#ddd);padding:9px 3px}
small{grid-column:1/-1;color:var(--muted-foreground,#777);font-size:12px}
b{font-weight:550;font-size:12px;color:var(--color)}
@media(prefers-color-scheme:dark){body{color:var(--foreground,#eee);background:var(--background,#202022)}}
</style>
<header aria-label="Filter results"></header>
<section aria-live="polite"></section>
<script>
const checks = ${JSON.stringify(rows).replaceAll("<", "\\u003c")}
const list = document.querySelector("section")
function filter(key) {
  list.replaceChildren()
  for (const button of document.querySelectorAll("button")) button.setAttribute("aria-pressed",button.className===key)
  for(const [area,check,status,note] of checks){
    if(key!=="all" && status!==key) continue
    const row=document.createElement("article")
    for(const [tag,text] of [["span",check],["b",status==="pass"?"Passed":"Skipped"],["small",area+" · "+note]]){
      const el=document.createElement(tag)
      el.className=status
      el.textContent=text
      row.append(el)
    }
    list.append(row)
  }
  list.scrollTop=0
}
for(const [key,label] of [["all","All"],["pass","Passed"],["skipped","Skipped"]]){
  const button=document.createElement("button")
  button.className=key
  button.textContent=label+" "+checks.filter(row=>key==="all"||row[2]===key).length
  button.onclick=()=>filter(key)
  document.querySelector("header").append(button)
}
filter("skipped")
</script></html>`;
