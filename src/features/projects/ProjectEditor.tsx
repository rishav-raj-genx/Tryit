import { prepareScreenshot, ScreenshotInputError } from './screenshot';
import { useParticipationBlocked } from '../operations/context';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useBlocker, useNavigate, useParams, useSearchParams } from 'react-router';
import type { AuthController } from '../auth/controller';
import type { PublicProfile } from '../auth/contracts';
import { ProjectError, parseProjectFields, type OwnedProject, type ProjectFields, type ProjectMutation } from './contracts';
import { ProjectContent } from './ProjectContent';
import { SignedImage } from './ProjectContent';
import { UnsavedDialog } from './UnsavedDialog';
import { useLeaveGuard } from './leave-context';
import type { OwnedImage, ProjectGateway, UploadInput } from './queries';
interface EditorProps {
  readonly auth: AuthController;
  readonly gateway: ProjectGateway | null;
}
interface DraftForm {
  readonly title: string;
  readonly tagline: string;
  readonly description: string;
  readonly tags: string;
  readonly liveUrl: string;
  readonly repositoryUrl: string;
}
function fileProblem(file: File | null): string {
  if (!file) return '';
  if (file.size === 0) return 'This file is empty. Choose a different screenshot.';
  if (file.size > 2_000_000) return 'Screenshot too large. Choose a file up to 2 MB or compress it first.';
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return 'Unsupported file type. Choose a JPEG, PNG or WebP.';
  return '';
}
type Errors = Partial<Record<keyof DraftForm | 'rights', string>>;
const empty: DraftForm = { title: '', tagline: '', description: '', tags: '', liveUrl: '', repositoryUrl: '' };
function formOf(fields: ProjectFields): DraftForm { return { title: fields.title, tagline: fields.tagline, description: fields.description, tags: fields.tags.join(', '), liveUrl: fields.liveUrl, repositoryUrl: fields.repositoryUrl }; }
function fieldsOf(form: DraftForm, full: boolean): {
  readonly fields: ProjectFields | null;
  readonly errors: Errors;
} {
  const errors: Errors = {};
  for (const key of ['title', 'tagline', 'description', 'tags', 'liveUrl', 'repositoryUrl'] as const) {
    try {
      parseProjectFields({ [key]: key === 'tags' ? form.tags.split(',').map(tag => tag.trim()).filter(Boolean) : form[key] });
      if (full && key !== 'tags' && !form[key].trim())
        errors[key] = 'This field is required for publication.';
    }
    catch {
      errors[key] = key === 'tags' ? 'Use up to five distinct tags, each 1–24 characters.' : key === 'liveUrl' ? 'Use a public HTTPS URL without query, fragment or credentials.' : key === 'repositoryUrl' ? 'Use https://github.com/owner/repo.' : `Use plain text within the ${String(key === 'title' ? 60 : key === 'tagline' ? 120 : 4000)}-character limit.`;
    }
  }
  if (Object.keys(errors).length)
    return { fields: null, errors };
  return { fields: parseProjectFields({ ...form, tags: form.tags.split(',').map(tag => tag.trim()).filter(Boolean) }, full), errors };
}
function failure(error: unknown): string {
  if (error instanceof ProjectError && error.kind === 'paused') return 'New project changes are temporarily paused. Your draft is kept; reading and removal remain available.';
  if (error instanceof ProjectError) {
    if (error.kind === 'repository_private') return 'GitHub could not find a public repository at this URL. Check the owner, name and repository visibility.';
    if (error.kind === 'limited') return 'GitHub verification reached its request limit. Wait before trying again.';
    if(error.kind==='repository_identity')return 'Repository identity changed. Review is required before publishing or changing this repository.';
    if (error.kind === 'verification')
      return 'Repository verification is unavailable. Your draft is saved; retry publication when the check is available.';
    if (error.kind === 'conflict')
      return 'A newer saved version exists. Check the saved version before trying again.';
    if (error.kind === 'duplicate')
      return 'You already have a project using this repository or demo. Edit the existing project.';
    if (error.kind === 'denied')
      return 'This action is unavailable. Recheck your account and the project status.';
    if (error.kind === 'validation')
      return 'The project could not be accepted. Review the fields and confirmations.';
  }
  return 'The result could not be confirmed. Keep your fields and check the saved version or retry the same request.';
}
function ProjectAccess({ auth, gateway, children }: {
  readonly auth: AuthController;
  readonly gateway: ProjectGateway | null;
  readonly children: (profile: PublicProfile, verified: boolean, gateway: ProjectGateway) => ReactNode;
}) {
  const state = useSyncExternalStore(auth.subscribe, auth.snapshot);
  const active = state.kind === 'account' && state.account.status === 'active' ? state.account.profile : null;
  const [cached, setCached] = useState<PublicProfile | null>(active);
  if (active && cached?.githubId !== active.githubId)
    setCached(active);
  else if (!active && state.kind !== 'error' && cached)
    setCached(null);
  const profile = active ?? (state.kind === 'error' ? cached : null);
  if (!gateway)
    return <><h1>Publishing unavailable</h1><p>Project editing is unavailable in this environment.</p></>;
  if (profile)
    return <div key={profile.githubId}>{!active && <p role="alert">Your account could not be rechecked. Your unsaved fields are kept in this tab. <button type="button" onClick={() => { void auth.refresh(); }}>Recheck account</button></p>}{children(profile, Boolean(active), gateway)}</div>;
  if (state.kind === 'account')
    return <><h1>Publishing unavailable</h1><p>Your account is {state.account.status}. <Link to="/settings">Privacy and closure</Link> · <Link to="/help">Account review</Link></p><button className="button button-secondary" onClick={() => { void auth.refresh(); }}>Recheck account</button></>;
  return <><h1>Publish your project</h1><p>Continue with GitHub to save a private draft and share your project.</p><button className="button button-primary" disabled={state.kind === 'loading' || state.kind === 'unavailable'} onClick={() => { void auth.signIn(window.location.pathname + window.location.search); }}>Continue with GitHub</button></>;
}
function SavedProjects({ gateway }: {
  readonly gateway: ProjectGateway;
}) {
  const [rows, setRows] = useState<readonly OwnedProject[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void gateway.owned(controller.signal).then(value => {
      if (!controller.signal.aborted)
        setRows(value);
    }, () => {
      if (!controller.signal.aborted)
        setError(true);
    });
    return () => { controller.abort(); };
  }, [gateway, attempt]);
  return <><h1>Your projects</h1><Link className="button button-primary" to="/submit?new=1">New project</Link><h2>Saved projects and drafts</h2>{error ? <div role="alert"><p>Saved projects could not be loaded.</p><button onClick={() => { setError(false); setAttempt(v => v + 1); }}>Try again</button></div> : rows === null ? <p role="status">Loading saved projects…</p> : rows.length ? <ul className="saved-projects">{rows.map(row => <li key={row.projectId}><Link to={`/p/${row.projectId}/edit`}>{row.title || 'Untitled draft'}</Link> <span>{row.state}{row.visibility !== 'visible' ? ` · ${row.visibility}` : ''}</span></li>)}</ul> : <p>No saved projects yet.</p>}</>;
}
interface PrivateEditorProps {
  readonly gateway: ProjectGateway;
  readonly profile: PublicProfile;
  readonly verified: boolean;
  readonly id?: string;
}
function PrivateEditor({ gateway, profile, verified, id }: PrivateEditorProps) {
  const participationBlocked = useParticipationBlocked();
  const navigate = useNavigate();
  const guard = useLeaveGuard();
  const setDirty = guard.setDirty;
  const [localId] = useState(() => id ?? crypto.randomUUID());
  const [form, setForm] = useState<DraftForm>(empty);
  const [saved, setSaved] = useState<OwnedProject | null>(null);
  const [loading, setLoading] = useState(Boolean(id));
  const [missing, setMissing] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [rights, setRights] = useState(false);
  const [remote, setRemote] = useState<OwnedProject | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [images, setImages] = useState<readonly OwnedImage[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [alt, setAlt] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [deleteText, setDeleteText] = useState('');
  const [confirm, setConfirm] = useState<'delete' | 'withdraw' | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const pending = useRef<ProjectMutation | null>(null);
  const verifiedRequest = useRef<string | null>(null);
  const uploadPending = useRef<UploadInput | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const allowLeave = useRef(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved ? formOf(saved) : empty) || file !== null || busy;
  useEffect(() => { setDirty(dirty); }, [dirty, setDirty]);
  const blocker = useBlocker(() => dirty && !allowLeave.current);
  useEffect(() => {
    const onUnload = (event: BeforeUnloadEvent): void => {
      if (dirty) {
        event.preventDefault();
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => { window.removeEventListener('beforeunload', onUnload); };
  }, [dirty]);
  useEffect(() => () => { inFlight.current?.abort(); setDirty(false); }, [setDirty]);
  useEffect(() => {
    if (!id)
      return;
    const controller = new AbortController();
    void Promise.all([gateway.own(id, controller.signal), gateway.images(id, controller.signal)]).then(([row, photos]) => {
      if (controller.signal.aborted)
        return;
      if (row) {
        setSaved(row);
        setForm(formOf(row));
        setImages(photos);
      }
      else
        setMissing(true);
      setLoading(false);
    }, () => {
      if (!controller.signal.aborted) {
        setMessage('The saved project could not be loaded. Reload to try again.');
        setLoading(false);
        setMissing(true);
      }
    });
    return () => { controller.abort(); };
  }, [id, gateway]);
  const [publishing, setPublishing] = useState(false);
  const [publishNotice, setPublishNotice] = useState('');
  function validate(next: Errors): void {
    setErrors(next);
    setMessage('');
    setPublishNotice('');
    const first = Object.keys(next)[0];
    if (first) document.getElementById('project-' + first)?.focus();
  }
  function update(key: keyof DraftForm, value: string): void { setPublishNotice(''); setErrors(current => ({ ...current, [key]: '' })); setForm(current => ({ ...current, [key]: value })); guard.setDirty(true); setPreview(false); }
  function start(): AbortSignal { inFlight.current?.abort(); const controller = new AbortController(); inFlight.current = controller; return controller.signal; }
  async function reload(signal: AbortSignal, replace: boolean): Promise<OwnedProject | null> {
    const [row, photos] = await Promise.all([gateway.own(localId, signal), gateway.images(localId, signal)]);
    if (signal.aborted)
      return null;
    setImages(photos);
    if (row) {
      if (replace) {
        setSaved(row);
        setForm(formOf(row));
        guard.setDirty(false);
      }
      else
        setRemote(row);
    }
    return row;
  }
  async function perform(input: ProjectMutation, publishAfterSave = false): Promise<void> {
    if (!verified)
      return;
    const signal = start();
    setBusy(true);
    setMessage('');
    const publishingNow = publishAfterSave || input.action === 'publish';
    setPublishing(publishingNow);
    setPublishNotice('');
    pending.current = input;
    try {
      if(verifiedRequest.current!==input.requestId){
        if(input.action==='publish'){await gateway.verifyRepository({projectId:input.projectId,expectedRevision:input.expectedRevision,purpose:'publish'},signal);verifiedRequest.current=input.requestId;}
        if(input.action==='save'&&saved?.firstPublishedAt&&input.fields.repositoryUrl!==saved.repositoryUrl){await gateway.verifyRepository({projectId:input.projectId,expectedRevision:input.expectedRevision,purpose:'change',url:input.fields.repositoryUrl},signal);verifiedRequest.current=input.requestId;}
      }
      const receipt = await gateway.mutate(input, signal);
      if (signal.aborted)
        return;
      if (input.action === 'delete' || input.action === 'withdraw') {
        allowLeave.current = true;
        guard.setDirty(false);
        void navigate('/submit');
        return;
      }
      const row = await reload(signal, true);
      signal.throwIfAborted();
      if (!row)
        throw new ProjectError('unavailable');
      if (input.action === 'publish' && (receipt.state !== 'published' || row.state !== 'published'))
        throw new ProjectError('conflict');
      pending.current = null;
      setUncertain(false);
      if (publishAfterSave) {
        if (row.revision !== receipt.revision || (row.state !== 'draft' && row.state !== 'withdrawn') || !('fields' in input) || JSON.stringify(formOf(row)) !== JSON.stringify(formOf(input.fields))) {
          setPublishNotice('Review the saved fields before publishing again.');
          return;
        }
        await perform({ action: 'publish', projectId: localId, requestId: crypto.randomUUID(), expectedRevision: row.revision, rightsConfirmed: true });
        return;
      }
      setMessage(input.action === 'publish' ? 'Published.' : row.firstPublishedAt ? 'Changes saved.' : 'Draft saved.');
      if (input.action === 'publish') {
        allowLeave.current = true;
        guard.setDirty(false);
        void navigate(`/p/${localId}`);
      }
    }
    catch (error: unknown) {
      if (!signal.aborted) {
        if (publishingNow) setPublishNotice(failure(error));
        else setMessage(failure(error));
        if (error instanceof ProjectError && error.kind !== 'unavailable')
          pending.current = null;
        setUncertain(pending.current !== null);
      }
    }
    finally {
      if (!signal.aborted) { setPublishing(false); setBusy(false); }
    }
  }
  async function save(): Promise<void> {
    if (uncertain)
      return;
    const result = fieldsOf(form, saved?.firstPublishedAt !== null && saved !== null);
    validate(result.errors);
    if (!result.fields)
      return;
    await perform({ action: saved ? 'save' : 'create', projectId: localId, requestId: crypto.randomUUID(), expectedRevision: saved?.revision ?? 0, fields: result.fields });
  }
  function showPreview(): void {
    const result = fieldsOf(form, true);
    validate(result.errors);
    if (result.fields)
      setPreview(true);
  }
  async function publish(): Promise<void> {
    const checked = fieldsOf(form, true);
    validate({ ...checked.errors, ...!rights ? { rights: 'Confirm that you have the right to share this work.' } : {} });
    if (!checked.fields || !rights || uncertain || file !== null || images.some(image => image.status === 'pending'))
      return;
    if (!saved || JSON.stringify(form) !== JSON.stringify(formOf(saved))) {
      await perform({ action: saved ? 'save' : 'create', projectId: localId, requestId: crypto.randomUUID(), expectedRevision: saved?.revision ?? 0, fields: checked.fields }, true);
      return;
    }
    await perform({ action: 'publish', projectId: localId, requestId: crypto.randomUUID(), expectedRevision: saved.revision, rightsConfirmed: true });
  }
  async function refreshMedia(signal: AbortSignal, baseline: OwnedProject): Promise<boolean> {
    const [row, photos] = await Promise.all([gateway.own(localId, signal), gateway.images(localId, signal)]);
    signal.throwIfAborted();
    if (!row) throw new ProjectError('denied');
    setImages(photos);
    if (JSON.stringify(formOf(row)) === JSON.stringify(formOf(baseline))) {
      setSaved(row);
      setRemote(null);
      return true;
    }
    setRemote(row);
    setMessage('A newer saved version exists. Your fields are kept; reconcile the saved version before editing again.');
    return false;
  }
  async function sendImage(): Promise<void> {
    if (!saved || !file || !verified)
      return;
    if (fileProblem(file) || !alt.trim() || Array.from(alt.trim()).length > 200) {
      setUploadError(fileProblem(file) || 'Add screenshot alt text of 1–200 characters before uploading.');
      return;
    }
    const signal = start();
    setBusy(true);
    setUploading(true);
    setProgress(null);
    setUploadError('');
    setMessage('');
    try {
      const prepared = await prepareScreenshot(file);
      signal.throwIfAborted();
      const existing = await gateway.images(localId, signal);
      const prior = uploadPending.current;
      const row = prior ? existing.find(image => image.requestId === prior.requestId) : undefined;
      if (row?.status === 'pending') {
        setImages(existing);
        setUploadError('The previous upload is still pending. Remove it below before retrying.');
        return;
      }
      if (row?.status !== 'ready') {
        const input: UploadInput = { projectId: localId, requestId: crypto.randomUUID(), expectedRevision: saved.revision, alt: alt.trim(), file: prepared };
        uploadPending.current = input;
        await gateway.upload(input, signal, setProgress);
      }
      if (signal.aborted)
        return;
      const synchronized = await refreshMedia(signal, saved);
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
      setAlt('');
      uploadPending.current = null;
      if (synchronized) setMessage('Screenshot saved.');
      guard.setDirty(JSON.stringify(form) !== JSON.stringify(formOf(saved)));
    }
    catch (error: unknown) {
      if (!signal.aborted) {
        setUploadError(error instanceof ScreenshotInputError ? error.message
          : error instanceof ProjectError && error.kind === 'limited' ? 'Uploads are busy or temporarily limited. Wait before retrying.'
          : error instanceof ProjectError && error.kind === 'paused'
          ? 'New screenshot work is paused. Your file is kept in this tab; check the saved screenshot list for earlier accepted or pending work.'
          : error instanceof ProjectError && error.kind === 'validation'
          ? 'The screenshot was rejected. Use a valid, nonanimated JPEG, PNG or WebP up to 2 MB. Large screenshots are resized before upload.'
          : error instanceof ProjectError && error.kind === 'denied'
          ? 'Screenshot access was denied. Check your sign-in and the saved project status before retrying.'
          : error instanceof ProjectError && error.kind === 'conflict'
          ? 'The saved project changed. Check the saved version before uploading again.'
          : 'Screenshot upload could not be confirmed. Retry to check the saved result; your file is kept in this tab.');
        try {
          await refreshMedia(signal, saved);
        }
        catch {
          setUploadError('Upload and saved-image checks are unavailable. Keep this tab open and retry when connected.');
        }
      }
    }
    finally {
      if (!signal.aborted) {
        setBusy(false);
        setUploading(false);
      }
    }
  }
  async function removeImage(image: OwnedImage): Promise<void> {
    if (!saved) return;
    const signal = start();
    setBusy(true);
    try {
      await gateway.removeImage(image.imageId, saved.revision, signal);
      await refreshMedia(signal, saved);
    } catch (error: unknown) {
      if (!signal.aborted) setMessage(failure(error));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  if (loading)
    return <p role="status">Loading private draft…</p>;
  if (missing)
    return <><h1>Project unavailable</h1><p role="alert">{message || 'Only the active owner can edit this project.'}</p><Link to="/submit">Back to saved projects</Link><button onClick={() => { window.location.reload(); }}>Reload</button></>;
  const restricted = saved !== null && saved.visibility !== 'visible';
  const checked = fieldsOf(form, true);
  const readyImages = images.filter(image => image.status === 'ready').map(image => ({ imageId: image.imageId, alt: image.alt }));
  return <div className="project-editor"><Link className="text-link" to="/submit">← Saved projects</Link><h1>{id ? 'Edit project' : 'Publish a project'}</h1><p>{saved?.firstPublishedAt ? 'Saved edits update this listing. Publication eligibility and project identity are rechecked by the server.' : 'Save an incomplete draft privately. Title, tagline, description, demo URL and public GitHub repository are required to publish. Tags and screenshots are optional.'}</p>
  {message && message !== 'Screenshot saved.' && <p role="status" className="editor-message">{message}</p>}{restricted && <p role="alert">This project is restricted. Editing and publication are unavailable. <Link to="/help">Request review</Link>.</p>}
  <form noValidate onSubmit={event => { event.preventDefault(); void save(); }}><fieldset disabled={busy || !verified || restricted}><legend className="sr-only">Project fields</legend>
    {(['title', 'tagline', 'description', 'tags', 'liveUrl', 'repositoryUrl'] as const).map(key => <div className="field" key={key}><label htmlFor={`project-${key}`}>{({ title: 'Title', tagline: 'Tagline', description: 'Description', tags: 'Tech tags', liveUrl: 'Live HTTPS URL', repositoryUrl: 'GitHub repository URL' })[key]}</label>{key === 'description' ? <textarea id={`project-${key}`} rows={7} value={form[key]} onChange={event => { update(key, event.currentTarget.value); }} aria-invalid={Boolean(errors[key])} aria-describedby={`hint-${key} error-${key}`}/> : <input id={`project-${key}`} type={key.endsWith('Url') ? 'url' : 'text'} value={form[key]} onChange={event => { update(key, event.currentTarget.value); }} aria-invalid={Boolean(errors[key])} aria-describedby={`hint-${key} error-${key}`}/>}
    <span className="field-hint" id={`hint-${key}`}>{({ title: '1–60 characters at publication', tagline: '1–120 characters at publication', description: '1–4,000 characters at publication', tags: 'Up to five tags, separated by commas', liveUrl: 'Public HTTPS demo. No credentials, query or fragment.', repositoryUrl: 'Public github.com/owner/repo URL. A link does not establish authorship.' })[key]}</span><span id={`error-${key}`} className="field-error">{errors[key]}</span></div>)}
  <div className="project-actions"><button className="button button-secondary" type="submit" disabled={uncertain || participationBlocked}>{saved?.firstPublishedAt ? 'Save changes' : 'Save draft'}</button><button className="button button-secondary" type="button" onClick={showPreview}>Preview</button></div></fieldset></form>
    {uncertain && <button className="button button-secondary" disabled={busy || !verified} onClick={() => {
        if (pending.current)
          void perform(pending.current);
      }}>Retry last request</button>}
  {saved && <p>Saved as {saved.state}, revision {saved.revision}. <Link to={`/p/${localId}/edit`}>Open saved project</Link></p>}
    {(saved || uncertain) && <button className="text-link" disabled={busy || !verified} onClick={() => {
        const signal = start();
        void reload(signal, false).then(row => {
          if (!row && !signal.aborted)
            setMessage('No saved copy was found. Retry the last request.');
        }, (error: unknown) => {
          if (!signal.aborted)
            setMessage(failure(error));
        });
      }}>Check saved version</button>}
  {remote && <section className="saved-version"><h2>Saved version · revision {remote.revision}</h2><p>{remote.title}</p><p>{remote.tagline}</p><p className="project-description">{remote.description}</p><button disabled={busy||!verified} onClick={() => { setSaved(remote); setForm(formOf(remote)); setRemote(null); setUncertain(false); pending.current = null; guard.setDirty(false); }}>Use saved version</button><button disabled={busy||!verified} onClick={() => { setSaved(remote); setRemote(null); setUncertain(false); pending.current = null; guard.setDirty(true); }}>Keep my fields with current revision</button></section>}
  <section className="image-editor"><h2>Screenshots <span>(optional, up to three)</span></h2>{!saved ? <p>Save your draft before adding screenshots.</p> : <><ul className="image-edit-list">{images.map(image => <li key={image.imageId}>{image.status === 'ready' && <SignedImage gateway={gateway} image={image} variant="thumbnail"/>}<span>{image.alt} · {image.status}</span><button disabled={busy || !verified} onClick={() => { void removeImage(image); }}>Remove screenshot</button></li>)}</ul><fieldset disabled={busy || !verified || restricted || participationBlocked || images.length >= 3}><legend className="sr-only">Add screenshot</legend><div className="field"><label htmlFor="screenshot-file">Screenshot file</label><input ref={fileInput} id="screenshot-file" type="file" accept="image/jpeg,image/png,image/webp" onChange={event => { const selected = event.currentTarget.files?.[0] ?? null; setFile(selected); uploadPending.current = null; guard.setDirty(true); setUploadError(fileProblem(selected)); setMessage(''); setPublishNotice(''); }}/></div><div className="field"><label htmlFor="screenshot-alt">Screenshot alt text</label><span className="field-hint">Required for uploads. Describe the screenshot in 1–200 characters.</span><input id="screenshot-alt" value={alt} onChange={event => { setAlt(event.currentTarget.value); uploadPending.current = null; setUploadError(fileProblem(file)); }}/></div><p className="field-hint">JPEG, PNG or WebP, up to 2 MB and 16 megapixels. Large screenshots are resized automatically. No animation.</p><button className="button button-secondary" disabled={!file || Boolean(fileProblem(file))} onClick={() => { void sendImage(); }}>{uploadError ? 'Retry screenshot' : 'Upload screenshot'}</button></fieldset>{file&&<button className="text-link" disabled={busy||!verified} onClick={()=>{setFile(null);setAlt('');setUploadError('');uploadPending.current=null;if(fileInput.current)fileInput.current.value='';}}>Clear selected screenshot</button>}{message === 'Screenshot saved.' && <p role="status">{message}</p>}{uploading && <div role="status">Uploading and checking screenshot… <progress aria-label="Screenshot upload" max={100} {...progress !== null ? { value: progress } : {}}/></div>}{uploadError && <p className="field-error" role="alert">{uploadError}</p>}</>}</section>
  {preview && !restricted && checked.fields && <section className="private-preview" aria-label="Private preview"><p className="eyebrow">Private preview · only you can see this</p><ProjectContent preview gateway={gateway} project={{ ...checked.fields, makerDisplayName: profile.displayName, makerGithubId: profile.githubId, makerGithubUsername: profile.githubUsername, images: readyImages }}/></section>}
  {saved?.state!=='published'&&<section className="publication"><h2>Ready to share?</h2><label className="checkbox-label"><input id="project-rights" type="checkbox" disabled={busy} checked={rights} onChange={event => { setRights(event.currentTarget.checked); setErrors(current => ({ ...current, rights: '' })); }} aria-invalid={Boolean(errors.rights)} aria-describedby="rights-error"/>I confirm I have the right to share this work.</label><p className="field-error" id="rights-error">{errors.rights}</p><button className="button button-primary" disabled={busy || !verified || restricted || participationBlocked || uncertain || file !== null || images.some(image => image.status === 'pending')} onClick={() => { void publish(); }}>Publish project</button>{!saved && <p>Publish saves a private draft first, then checks your public GitHub repository.</p>}
    {publishing && <p role="status">Saving and checking GitHub before publication…</p>}
    {publishNotice && <p className="field-error" role="alert">{publishNotice}</p>}
    {uncertain && <p>Check the saved version or use Retry last request above before publishing again.</p>}
    {images.some(image => image.status === 'pending') && <p role="status">A screenshot is still pending. Check the saved version or remove the pending screenshot above.</p>}
    {file&&<p>Upload or clear the selected screenshot before publishing.</p>}</section>}
  {saved && <section className="project-lifecycle"><h2>Manage listing</h2>{saved.state === 'published' && <button className="button button-secondary" disabled={busy || !verified} onClick={() => { setConfirm('withdraw'); }}>Withdraw listing</button>}<button className="button button-secondary" disabled={busy || !verified} onClick={() => { setConfirm('delete'); }}>Delete project</button>{confirm && <div role="group" aria-label="Confirm listing change"><p>{confirm === 'delete' ? 'Deletion is permanent. Type DELETE to confirm.' : 'Withdraw this listing from public view? You can republish the same listing later.'}</p>{confirm === 'delete' && <label>Type DELETE<input value={deleteText} onChange={event => { setDeleteText(event.currentTarget.value); }}/></label>}<button disabled={busy || (confirm === 'delete' && deleteText !== 'DELETE')} onClick={() => { void perform(confirm === 'delete' ? { action: 'delete', projectId: localId, expectedRevision: saved.revision, requestId: crypto.randomUUID(), confirmation: 'DELETE' } : { action: 'withdraw', projectId: localId, expectedRevision: saved.revision, requestId: crypto.randomUUID() }); }}>Confirm {confirm === 'delete' ? 'deletion' : 'withdrawal'}</button><button onClick={() => { setConfirm(null); }}>Cancel</button></div>}</section>}
  {blocker.state === 'blocked' && <UnsavedDialog stay={() => { blocker.reset(); }} leave={() => { guard.setDirty(false); blocker.proceed(); }}/>}
  </div>;
}
export function ProjectEditor({ auth, gateway }: EditorProps) { const { id } = useParams(); const [params] = useSearchParams(); return <ProjectAccess auth={auth} gateway={gateway}>{(profile, verified, api) => id || params.get('new') === '1' ? <PrivateEditor key={profile.githubId + ':' + (id ?? 'new')} gateway={api} profile={profile} verified={verified} {...id ? { id } : {}}/> : <SavedProjects key={profile.githubId} gateway={api}/>}</ProjectAccess>; }
