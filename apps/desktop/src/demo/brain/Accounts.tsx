import { Plus } from "./icons";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ACCOUNTS, CUSTOMER_APPS } from "./data";
import { Card, hasLogo, SectionTitle, ServiceIcon } from "./parts";
import { useBrain } from "./store";

/// Customers with plan, yearly value and next step, read from whatever CRM or billing app is connected.
export default function Accounts() {
  const { open, say, sources } = useBrain();
  const apps = sources.filter(s => s.service && CUSTOMER_APPS.includes(s.service));
  const connected = apps.length > 0;
  const from = (link: string) => apps.find(app => app.name === link) ?? apps[0];
  return <section className="flex flex-col gap-2"><SectionTitle trailing={connected && <Button size="xs" variant="ghost" onClick={() => say(`Read again from ${apps.map(app => app.name).join(" and ")}.`)}>Read again</Button>}>Accounts</SectionTitle>
    {!connected ? <Card className="flex flex-wrap items-center gap-3 px-3.5 py-3.5 text-ui"><p className="min-w-0 flex-1 basis-56 text-muted-foreground">Connect where your customers live to see their plan, yearly value and next step.</p>
      <Button size="sm" variant="outline" onClick={() => open({ kind: "add", customers: true })}><Plus />Integrations</Button></Card>
      : <Card className="overflow-x-auto"><table className="w-full min-w-[540px] text-left text-ui"><thead className="text-muted-foreground"><tr className="border-b border-hairline [&>th]:px-3.5 [&>th]:py-2 [&>th]:font-normal"><th>Company</th><th>Plan</th><th className="text-right">A year</th><th>Next</th><th><span className="sr-only">Source</span></th></tr></thead>
        <tbody>{ACCOUNTS.map(a => ({ ...a, app: from(a.link) })).map(a => <tr key={a.company} className="border-b border-hairline last:border-0 hover:bg-accent/60 [&>td]:px-3.5 [&>td]:py-2.5"><td className="font-medium">{a.company}</td><td>{a.plan}</td><td className="text-right tabular-nums">{a.year}</td><td className="text-muted-foreground">{a.next}</td>
          <td className="text-right"><Tooltip><TooltipTrigger asChild><Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => say(`This would open ${a.company} in ${a.app.name}.`)}>{hasLogo(a.app.service!) && <ServiceIcon id={a.app.service!} className="size-3.5" />}{a.app.name}</Button></TooltipTrigger><TooltipContent>Read from {a.app.name} {a.read}</TooltipContent></Tooltip></td></tr>)}</tbody></table></Card>}
  </section>;
}
