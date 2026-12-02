/**
 * Browser checks shared by the Blog, LinkedIn and video reviews. Starts from an approved artifact with the review step
 * open, outdates the approval the way a person would, and approves the new revision. Run by those scripts, not alone.
 */
export async function approvalCycle({ browser, login, watch, page, mgr, viewerEmail, objectiveUrl, goStep, visible, check, shot, base, org, kind, reopen, confirm }) {
  const id = objectiveUrl.split('/').pop();
  const headers = { 'x-organization-id': org };
  const call = (p, method, path, data) => p.context().request[method](`${base}/api/v1${path}`, { headers, ...(data !== undefined && { data }) });
  const read = async () => (await (await call(page, 'get', `/objectives/${id}`)).json()).data.objective;
  const approvalOf = (o) => ({ deliverable: o.deliverables.find((d) => d.kind === kind)?.approval, recorded: Boolean(o.steps.find((s) => s.id === 'review').output.approval) });

  const forged = await call(page, 'patch', `/objectives/${id}/steps/review`, { output: { approval: { approvedAt: new Date().toISOString(), reviewer: 'Someone else' } } });
  check('an approval cannot be written into the step through the API', forged.status() === 409, String(forged.status()));

  await reopen(id);
  await page.goto(objectiveUrl);
  await goStep(page, 'Review');
  check('after reopening, the review step offers a new review request', await visible(page.getByRole('button', { name: 'Request review' })));
  check('...and no longer says the content was approved', (await page.getByText(/Approved .* by /).count()) === 0);
  const after = await read();
  const noun = { BLOG_ARTICLE: 'Article', POST: 'Post', VIDEO_RENDER: 'Video' }[kind];
  check('...the approval summary shows it is outdated and not ready', await approvalSummary(page, [`${noun}: Approval outdated`], 'Not ready'));
  check('...the objective holds no approval', approvalOf(after).deliverable === 'NONE' && !approvalOf(after).recorded && after.status === 'IN_PROGRESS', JSON.stringify(approvalOf(after)));
  const history = (await (await call(page, 'get', `/objectives/${id}/activity?limit=60`)).json()).data.items;
  check('...the history records that the approval no longer stands', history.some((a) => a.type === 'APPROVAL_INVALIDATED'));
  await shot(page, '12b-approval-withdrawn');

  await page.getByRole('button', { name: 'Request review' }).first().click();
  await page.getByText(/locked while it is in review/).first().waitFor({ timeout: 20000 });
  const pending = (await read()).reviews.find((r) => r.status === 'PENDING');
  const vCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const viewer = await login(vCtx, viewerEmail);
  watch(viewer, 'viewer-review');
  await viewer.goto(objectiveUrl);
  await goStep(viewer, 'Review');
  await viewer.getByRole('radio', { name: /^Review/ }).click();
  await visible(viewer.getByText('Waiting', { exact: true }));
  check('a viewer sees the pending review without approval controls', (await viewer.getByRole('button', { name: 'Approve', exact: true }).count()) === 0 && (await viewer.getByRole('button', { name: 'Send back…' }).count()) === 0);
  const denied = await call(viewer, 'post', `/objectives/${id}/reviews/${pending.id}/decision`, { decision: 'APPROVE' });
  check('...and cannot approve it through the API', denied.status() === 403, String(denied.status()));
  await vCtx.close();

  await mgr.reload();
  await goStep(mgr, 'Review');
  if (confirm) await confirm(mgr);
  await mgr.getByRole('radio', { name: /^Review/ }).click();
  await mgr.getByRole('button', { name: 'Approve', exact: true }).click();
  await visible(mgr.getByText('Approved', { exact: true }));
  await page.reload();
  await goStep(page, 'Review');
  check('the new revision is approved after a new review', await visible(page.getByText(/Approved .* by /)));
  check('...the summary says approved, and that nothing is published by it', await approvalSummary(page, [`${noun}: Approved`], 'does not publish it'));
  const final = await read();
  check('...and the objective agrees', approvalOf(final).deliverable === 'APPROVED' && approvalOf(final).recorded && final.status === 'APPROVED', JSON.stringify(approvalOf(final)));
}

/** The server-computed approval summary beside an objective: waits until it shows exactly these states. */
export async function approvalSummary(page, states, text) {
  return page
    .waitForFunction(
      ([expected, wanted]) => {
        const box = document.querySelector('section[aria-label="Approvals"]');
        if (!box) return false;
        const rows = [...box.querySelectorAll('li')].map((li) => [...li.children].map((c) => c.textContent.trim()).join(': '));
        return JSON.stringify(rows) === JSON.stringify(expected) && (!wanted || box.textContent.includes(wanted));
      },
      [states, text ?? null],
      { timeout: 20000 },
    )
    .then(() => true, () => false);
}

/** Reopens a Content Studio item in its own screen. */
export const reopenInContentStudio = ({ page, base, org, area, check, visible }) => async (id) => {
  const content = (await (await page.context().request.get(`${base}/api/v1/${area}/${id}/content`, { headers: { 'x-organization-id': org } })).json()).data;
  await page.goto(`${base}/content-studio/${content.contentId}`);
  await page.getByRole('button', { name: /Reopen as draft/ }).click();
  check('the content can be reopened in Content Studio', await visible(page.getByRole('button', { name: /Submit for review/ })));
};

/** Reopens an approved video from the review step. */
export const reopenVideo = ({ page, goStep, check, visible }) => async () => {
  await goStep(page, 'Review');
  await page.getByRole('button', { name: /Reopen to edit/ }).click();
  check('an approved video can be reopened', await visible(page.getByRole('button', { name: 'Request review' })));
};

/** Confirms every item of the video QA checklist. */
export const confirmChecklist = async (mgr) => {
  await mgr.getByRole('heading', { name: 'Reviewer checklist' }).waitFor({ timeout: 20000 });
  const boxes = mgr.getByRole('checkbox');
  const n = await boxes.count();
  for (let i = 0; i < n; i += 1) {
    await boxes.nth(i).click();
    await mgr.waitForFunction(([idx]) => document.querySelectorAll('input[type=checkbox]')[idx]?.checked, [i], { timeout: 15000 }).catch(() => undefined);
  }
  await mgr.waitForLoadState('networkidle');
};
