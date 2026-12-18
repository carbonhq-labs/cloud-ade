import { createRoot } from "react-dom/client";

import AssistantMessage from "@/components/chat/AssistantMessage";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { ChatSessionContext } from "@/hooks/useChatSession";
import "streamdown/styles.css";
import "../App.css";

const RESPONSE = `The changelog now starts at 0.1.0 everywhere.

1. All the 0.30–0.33 beta entries are gone from [CHANGELOG.md](/Users/me/app/CHANGELOG.md).
2. I removed \`appChangelog\`, which existed only to hide those entries from the app on stable. I also updated its test and the note in [releases.md](/Users/me/app/docs/releases.md).
3. A long sentence carrying two files, [report.pdf](/Users/me/app/report.pdf) and [export.zip](/Users/me/app/export.zip), to check the chips wrap with the line.

A link on its own line keeps the full card:

[CHANGELOG.md](/Users/me/app/CHANGELOG.md)
`;

function Demo() {
  return (
    <TooltipProvider>
      <ChatSessionContext.Provider value={{ cwd: "/Users/me/app", sessionId: "demo-session" }}>
        <main className="mx-auto flex max-w-3xl flex-col gap-6 p-8 pb-48">
          <DemoThemeBar />
          <h1 className="text-lg font-semibold">Files linked in a response</h1>
          <p className="text-ui text-muted-foreground">
            A file link inside a sentence draws as a chip the height of the line; alone in its paragraph it keeps the card.
          </p>
          <AssistantMessage text={RESPONSE} />
        </main>
      </ChatSessionContext.Provider>
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Demo />);
