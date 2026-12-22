// Resolved provider privacy disclosure shared by the review screen and the
// corroborated receipt. Plain text only — stored strings are sanitized by
// privacyDisclosureView before they reach this component.
import { Card } from "../../../shared/components/ui/Card";
import { Label } from "../../../shared/components/ui/Label";
import { Section, SectionHead } from "../../../shared/components/ui/Section";
import type { PrivacyDisclosureView } from "../utils/agentPaymentsModel";

function DisclosureGroup({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="flex flex-col gap-1">
      <Label>{title}</Label>
      <ul className="flex list-disc flex-col gap-1 pl-4 font-sans text-sm text-foreground">
        {items.map((item, index) => (
          <li key={index} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PrivacyDisclosure({
  view,
  title = "Privacy limits",
}: {
  view: PrivacyDisclosureView;
  title?: string;
}) {
  return (
    <Section>
      <SectionHead className="flex flex-col gap-2">
        <h2 className="font-sans text-base font-semibold text-foreground">{title}</h2>
        <Card className="flex flex-col gap-3 px-4 py-3">
          <Label>{view.modeLabel}</Label>
          {view.legacy ? (
            <p className="font-sans text-sm text-muted-foreground">{view.detail}</p>
          ) : (
            <>
              <DisclosureGroup title="What is hidden" items={view.hides} />
              <DisclosureGroup title="What stays public" items={view.leaks} />
              <DisclosureGroup title="Who you trust" items={view.trust} />
              {view.notes && <p className="font-sans text-sm text-muted-foreground">{view.notes}</p>}
            </>
          )}
          {view.basisLabel && (
            <span className="font-sans text-xs text-muted-foreground">{view.basisLabel}</span>
          )}
        </Card>
      </SectionHead>
    </Section>
  );
}
