import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  CodeBlock,
  EmptyState,
  Heading,
  Inline,
  Link,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Tag,
  TagGroup,
  Text,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { backportCommands, backportFor, backportStatusText, backportSummary, exposureOf, normaliseVersion } from '../lib/logic';
import type { OriginReport, ReportCandidate } from '../lib/report';
import type { Decision } from '../index';

interface PanelData {
  issueKey: string;
  report: OriginReport | null;
  denied?: boolean;
  decision?: Decision;
  visibleIssues?: Record<string, string>;
  backportTasks?: Record<string, string>;
  canEdit?: boolean;
}

const strengthLozenge = {
  high: 'success',
  medium: 'inprogress',
  low: 'moved',
} as const;

// "Confidence" here is how concentrated the evidence is, not a probability, so the label says so.
const strengthLabel = {
  high: 'Strong evidence',
  medium: 'Moderate evidence',
  low: 'Weak evidence',
} as const;

function short(commit: string) {
  return commit.slice(0, 8);
}

function evidenceText(c: ReportCandidate): string {
  return c.evidence.map((e) => `${e.path.split('/').pop()}:${e.line}  ${e.text.trim()}`).join('\n');
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Release tags in version order (3.8.1 before 3.8.10), not tag-creation order. */
function byVersion(tags: string[]): string[] {
  return [...tags].sort((a, b) => normaliseVersion(a).localeCompare(normaliseVersion(b), undefined, { numeric: true }));
}

function appliedText(v: { names: string[]; total?: number }): string {
  const total = v.total ?? v.names.length;
  const left = total - v.names.length;
  return left > 0
    ? `${v.names.length} of ${total} affected versions applied: ${v.names.join(', ')}. ${left} need review.`
    : `Affects versions set: ${v.names.join(', ')}`;
}

function CommitRef({ c }: { c: { commit: string; url?: string } }) {
  return c.url ? (
    <Link href={c.url} openNewTab>
      {short(c.commit)}
    </Link>
  ) : (
    <Strong>{short(c.commit)}</Strong>
  );
}


const tileStyle = xcss({
  backgroundColor: 'color.background.neutral',
  borderRadius: 'border.radius',
  padding: 'space.150',
});

const alertTileStyle = xcss({
  backgroundColor: 'color.background.danger',
  borderRadius: 'border.radius',
  padding: 'space.150',
});

const stepTone = {
  origin: xcss({ backgroundColor: 'color.background.information', borderColor: 'color.border.information', borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'border.radius', paddingBlock: 'space.100', paddingInline: 'space.150' }),
  neutral: xcss({ backgroundColor: 'color.background.neutral', borderColor: 'color.border', borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'border.radius', paddingBlock: 'space.100', paddingInline: 'space.150' }),
  fix: xcss({ backgroundColor: 'color.background.success', borderColor: 'color.border.success', borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'border.radius', paddingBlock: 'space.100', paddingInline: 'space.150' }),
  danger: xcss({ backgroundColor: 'color.background.danger', borderColor: 'color.border.danger', borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'border.radius', paddingBlock: 'space.100', paddingInline: 'space.150' }),
};

function Tile({ value, label, alert = false }: { value: string; label: string; alert?: boolean }) {
  return (
    <Box xcss={alert ? alertTileStyle : tileStyle}>
      <Stack space="space.025">
        <Heading size="medium">{value}</Heading>
        <Text size="small">{label}</Text>
      </Stack>
    </Box>
  );
}

function Step({ label, tone, children }: { label: string; tone: keyof typeof stepTone; children: React.ReactNode }) {
  return (
    <Box xcss={stepTone[tone]}>
      <Stack space="space.025">
        <Text size="small">
          <Strong>{label}</Strong>
        </Text>
        {children}
      </Stack>
    </Box>
  );
}

const Arrow = () => <Text size="small">{'\u2193'}</Text>;

/** At-a-glance summary and the bug's lineage, built only from the stored report. */
function Lineage({
  issueKey,
  report,
  lead,
  confirmed,
  exposure,
}: {
  issueKey: string;
  report: OriginReport;
  lead: ReportCandidate;
  confirmed: boolean;
  exposure: { affectsVersions: string[]; missingFixBranches: string[] } | null;
}) {
  const releases = exposure ? byVersion(exposure.affectsVersions) : null;
  const branches = exposure ? exposure.missingFixBranches : null;
  const originTicket = lead.issueKeys[0];
  const fixKey = report.fix.issueKey && report.fix.issueKey === issueKey ? 'this bug' : report.fix.issueKey;
  return (
    <Stack space="space.100">
      <Inline space="space.100" shouldWrap>
        <Tile value={releases ? String(releases.length) : '-'} label={releases?.length === 1 ? 'affected release' : 'affected releases'} />
        <Tile value={branches ? String(branches.length) : '-'} label={branches?.length === 1 ? 'branch missing the fix' : 'branches missing the fix'} alert={Boolean(branches && branches.length > 0)} />
        <Tile value={confirmed ? 'Confirmed' : 'Unconfirmed'} label="cause" />
      </Inline>
      <Stack space="space.050">
        <Step label={confirmed ? 'CONFIRMED ORIGIN' : 'LIKELY ORIGIN'} tone="origin">
          <Text>{[short(lead.commit), originTicket, lead.date.slice(0, 4)].filter(Boolean).join(' \u00b7 ')}</Text>
        </Step>
        <Arrow />
        <Step label="SHIPPED IN" tone="neutral">
          <Text>
            {releases === null
              ? 'Worked out for the top three candidates only'
              : releases.length === 0
                ? 'No release without the fix'
                : releases.length === 1
                  ? releases[0]
                  : `${releases.length} releases, ${releases[0]} to ${releases[releases.length - 1]}`}
          </Text>
        </Step>
        <Arrow />
        <Step label="FIX" tone="fix">
          <Text>{[short(report.fix.commit), fixKey, report.fix.date.slice(0, 4)].filter(Boolean).join(' \u00b7 ')}</Text>
        </Step>
        <Arrow />
        <Step label="STILL MISSING THE FIX" tone={branches && branches.length > 0 ? 'danger' : branches ? 'fix' : 'neutral'}>
          {branches === null ? (
            <Text>Worked out for the top three candidates only</Text>
          ) : branches.length === 0 ? (
            <Lozenge appearance="success">No maintained branch</Lozenge>
          ) : (
            <Inline space="space.050" shouldWrap>
              {branches.map((b) => (
                <Lozenge key={b} appearance="removed">{`${b}: fix not detected`}</Lozenge>
              ))}
            </Inline>
          )}
        </Step>
      </Stack>
    </Stack>
  );
}

const App = () => {
  const [data, setData] = useState<PanelData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData((await invoke('getPanel')) as PanelData);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (name: string, payload: Record<string, unknown> = {}, success?: (r: unknown) => string) => {
    setBusy(name);
    setNotice(null);
    try {
      const result = await invoke(name, payload);
      if (success) setNotice(success(result));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  if (error && !data) {
    return <SectionMessage appearance="error" title="Origin could not load">{<Text>{error}</Text>}</SectionMessage>;
  }
  if (!data) return <Spinner label="Loading Origin" />;

  if (data.denied) {
    return <SectionMessage appearance="warning" title="Origin">{<Text>You do not have access to this issue.</Text>}</SectionMessage>;
  }

  if (!data.report) {
    return (
      <EmptyState
        header="No trace for this bug yet"
        description="Origin traces a bug when its fix is merged: the runner in your CI pipeline reports which change introduced it. A Jira admin can set this up, or load demo data, from Apps > Origin."
      />
    );
  }

  const { report, decision } = data;
  const rejected = decision?.rejected ?? [];
  const remaining = report.candidates.filter((c) => !rejected.includes(c.commit));
  const confirmed = decision?.confirmed ? report.candidates.find((c) => c.commit === decision.confirmed!.commit) : undefined;
  const lead = confirmed ?? remaining[0];
  const exposure = lead ? exposureOf(report, lead.commit) : null;
  const others = report.candidates.filter((c) => c !== lead && !rejected.includes(c.commit));
  const visible = data.visibleIssues ?? {};
  const canEdit = Boolean(data.canEdit);

  return (
    <Stack space="space.200">
      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {notice && (
        <SectionMessage appearance="success">
          <Text>{notice}</Text>
        </SectionMessage>
      )}

      {!lead && (
        <SectionMessage appearance="warning" title="No candidate left">
          <Text>
            {report.candidates.length === 0
              ? 'The fix changed no traceable code lines (for example only tests or docs), so there is nothing to trace.'
              : 'You ruled out every candidate.'}
          </Text>
          {rejected.length > 0 && canEdit && (
            <Button appearance="subtle" onClick={() => act('resetDecision')}>
              Start over
            </Button>
          )}
        </SectionMessage>
      )}

      {lead && <Lineage issueKey={data.issueKey} report={report} lead={lead} confirmed={Boolean(confirmed)} exposure={exposure} />}

      {lead && (
        <SectionMessage
          appearance={confirmed ? 'success' : 'information'}
          title={confirmed ? 'Cause confirmed' : 'Likely introduced by'}
        >
          <Stack space="space.100">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <CommitRef c={lead} />
              <Text>{lead.title}</Text>
            </Inline>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Lozenge appearance={strengthLozenge[lead.confidence]}>{strengthLabel[lead.confidence]}</Lozenge>
              <Text>
                {lead.author}, {lead.date.slice(0, 10)}. Wrote {lead.lineCount} of the {report.stats.linesTraced} lines this fix
                changed.
              </Text>
            </Inline>
            {lead.issueKeys.length > 0 && (
              <Inline space="space.100" shouldWrap>
                <Text>Origin ticket:</Text>
                {lead.issueKeys.map((k) =>
                  visible[k] ? (
                    <Link key={k} href={`/browse/${k}`}>
                      {`${k} ${visible[k]}`}
                    </Link>
                  ) : (
                    <Text key={k}>{`${k} (not on this site)`}</Text>
                  ),
                )}
              </Inline>
            )}
            <Text>Evidence strength is the share of the fix's changed lines that this commit last wrote. It is a lead for review, not a probability.</Text>
            {report.mode === 'adjacent-lines' && (
              <Text>This fix only added code, so Origin looked at the lines around the additions. Treat it as a lead, not a verdict.</Text>
            )}
            {confirmed && decision?.confirmed && (
              <Text>
                Confirmed {decision.confirmed.at.slice(0, 10)}
                {decision.confirmed.linkedTo ? `, linked to ${decision.confirmed.linkedTo}` : ''}.
              </Text>
            )}
          </Stack>
        </SectionMessage>
      )}

      {lead && (
        <Stack space="space.050">
          <Heading size="xsmall">Evidence</Heading>
          <CodeBlock text={evidenceText(lead)} language="text" showLineNumbers={false} />
        </Stack>
      )}

      {lead && !confirmed && (
        <Inline space="space.100">
          <LoadingButton
            appearance="primary"
            isDisabled={!canEdit || busy !== null}
            isLoading={busy === 'confirmCause'}
            onClick={() =>
              act('confirmCause', { commit: lead.commit }, () =>
                lead.issueKeys.some((k) => visible[k]) ? 'Linked and commented on this bug.' : 'Recorded in a comment on this bug.',
              )
            }
          >
            Confirm cause
          </LoadingButton>
          <Button isDisabled={busy !== null} onClick={() => act('rejectCandidate', { commit: lead.commit })}>
            Not this one
          </Button>
        </Inline>
      )}
      {!canEdit && lead && !confirmed && <Text>You need permission to edit and link this issue to confirm.</Text>}

      {others.length > 0 && !confirmed && (
        <Stack space="space.050">
          <Heading size="xsmall">Other candidates</Heading>
          {others.map((c) => (
            <Inline key={c.commit} space="space.100" alignBlock="center" shouldWrap>
              <CommitRef c={c} />
              <Text>{c.title}</Text>
              <Lozenge>{`${Math.round(c.share * 100)}% of lines`}</Lozenge>
            </Inline>
          ))}
        </Stack>
      )}

      {lead && exposure === null && (
        <SectionMessage appearance="information" title="Releases and branches">
          <Text>Release analysis is worked out for the top three candidates only. Confirm one of those to see which releases and branches it affects.</Text>
        </SectionMessage>
      )}

      {lead && exposure && (
        <Stack space="space.050">
          <Heading size="xsmall">{lead === report.candidates[0] ? 'Shipped in' : 'Shipped in (for this candidate)'}</Heading>
          {exposure.affectsVersions.length === 0 ? (
            <Text>No release tag contains this candidate without also containing the fix.</Text>
          ) : (
            <>
              <TagGroup>
                {byVersion(exposure.affectsVersions).slice(-12).map((v) => (
                  <Tag key={v} text={v} />
                ))}
              </TagGroup>
              {exposure.affectsVersions.length > 12 && <Text>{`and ${exposure.affectsVersions.length - 12} earlier releases`}</Text>}
              {decision?.versionsApplied && decision.versionsApplied.commit === lead.commit ? (
                <Text>{appliedText(decision.versionsApplied)}</Text>
              ) : (
                <Box>
                  <LoadingButton
                    isDisabled={!canEdit || busy !== null}
                    isLoading={busy === 'applyVersions'}
                    onClick={() =>
                      act('applyVersions', { commit: lead.commit }, (r) => {
                        const res = r as { applied: number; total: number; failed: string[]; notAttempted: number };
                        const left = res.total - res.applied;
                        return left > 0
                          ? `${res.applied} of ${res.total} affected versions applied. ${left} need review (not created automatically).`
                          : `All ${res.total} affected versions applied.`;
                      })
                    }
                  >
                    Set Affects versions
                  </LoadingButton>
                </Box>
              )}
            </>
          )}
        </Stack>
      )}

      {lead && exposure && (
        <Stack space="space.100">
          <Heading size="xsmall">Branches still missing the fix</Heading>
          {exposure.missingFixBranches.length === 0 ? (
            <Text>No maintained release branch carries this candidate without the fix.</Text>
          ) : (
            <>
              <Text>These branches contain the suspected cause and not the fix (or a backport of it).</Text>
              {exposure.missingFixBranches.map((branch) => {
                const view = backportFor(report, branch);
                const task = data.backportTasks?.[branch];
                return (
                  <Inline key={branch} space="space.100" alignBlock="center" shouldWrap>
                    <Lozenge appearance="removed">{branch}</Lozenge>
                    {view.applies === 'clean' && <Lozenge appearance="success">Fix applies cleanly</Lozenge>}
                    {view.applies === 'conflict' && (
                      <Lozenge appearance="moved">{`Conflicts in ${plural(view.conflictedFiles.length, 'file')}`}</Lozenge>
                    )}
                    {task ? (
                      <Link href={`/browse/${task}`}>{`Backport task ${task}`}</Link>
                    ) : (
                      <Button
                        appearance="subtle"
                        isDisabled={!canEdit || busy !== null}
                        onClick={() => {
                          setNotice(null);
                          setPreview(preview === branch ? null : branch);
                        }}
                      >
                        Create backport task
                      </Button>
                    )}
                  </Inline>
                );
              })}
              {preview && exposure.missingFixBranches.includes(preview) && !data.backportTasks?.[preview] && (
                <SectionMessage appearance="information" title={backportSummary(data.issueKey, preview)}>
                  <Stack space="space.100">
                    <Text>A task in this project, linked to this bug, with the fix commit and these details:</Text>
                    <Text>{backportStatusText(backportFor(report, preview))}</Text>
                    <CodeBlock text={backportCommands(data.issueKey, report.fix.commit, preview, report.fix.merge === true).join('\n')} language="bash" showLineNumbers={false} />
                    <Inline space="space.100">
                      <LoadingButton
                        appearance="primary"
                        isDisabled={busy !== null}
                        isLoading={busy === 'createBackportTask'}
                        onClick={async () => {
                          await act('createBackportTask', { commit: lead.commit, branch: preview }, (r) => {
                            const res = r as { key: string; existed: boolean };
                            return res.existed
                              ? `A backport task for ${preview} already exists: ${res.key}. No new task was created.`
                              : `Created ${res.key} for ${preview}${(r as { linked?: boolean }).linked ? ' and linked it to this bug' : ''}.`;
                          });
                          setPreview(null);
                        }}
                      >
                        Create task
                      </LoadingButton>
                      <Button appearance="subtle" isDisabled={busy !== null} onClick={() => setPreview(null)}>
                        Cancel
                      </Button>
                    </Inline>
                  </Stack>
                </SectionMessage>
              )}
            </>
          )}
        </Stack>
      )}

      <Text>
        Fix <CommitRef c={report.fix} /> in {report.repository.name}. Traced {plural(report.stats.linesTraced, 'line')} in{' '}
        {plural(report.stats.filesTraced, 'file')}; skipped {plural(report.stats.linesSkipped, 'blank, comment, test or doc line')}.
      </Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
