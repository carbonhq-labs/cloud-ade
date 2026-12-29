"""Moves an Atom between two real servers with a stand-in agent. Run it after
`cargo build --no-default-features --features serve --bin carbon-serve`."""
import json, os, pathlib, shutil, signal, subprocess, sys, tempfile, time, uuid

HERE = pathlib.Path(__file__).resolve().parent
SERVER = HERE.parent / 'src-tauri/target/debug/carbon-serve'
root = pathlib.Path(tempfile.mkdtemp(prefix='carbon-atom-move-'))
JS = r"""
const { home, cmd, args } = JSON.parse(require('fs').readFileSync(0, 'utf8'));
const read = name => require('fs').readFileSync(home + '/' + name, 'utf8').trim();
const ws = new WebSocket('ws://127.0.0.1:' + read('serve-port').split(/\s+/)[0]);
setTimeout(() => process.exit(1), 15000).unref();
ws.onopen = () => ws.send(JSON.stringify({ v: 1, token: read('serve-token') }));
ws.onmessage = ({ data }) => {
  const reply = JSON.parse(data);
  if (reply.v === 1) ws.send(JSON.stringify({ id: 1, cmd, args }));
  if (reply.id === 1) process.stdout.write(JSON.stringify(reply), () => process.exit(0));
};
"""

def wait_for(check, what, seconds=15):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        try:
            if found := check():
                return found
        except (OSError, ValueError, KeyError, StopIteration):
            pass
        time.sleep(0.05)
    logs = '\n'.join(p.read_text()[-2000:] for p in root.glob('*/server.log'))
    raise AssertionError(f'timed out: {what}\n{logs}')

class Machine:
    def __init__(self, name):
        self.home = root / name
        (self.home / 'bin').mkdir(parents=True)
        (self.home / 'claude/projects/fixture').mkdir(parents=True)
        for tool in ['claude', 'gh']:
            path = self.home / 'bin' / tool
            path.write_text(f'#!{sys.executable}\n' + (HERE / f'fixtures/inbox-{tool}.py').read_text())
            path.chmod(0o755)
        self.process = None
        self.start()

    def start(self):
        env = {**os.environ, 'CARBON_HOME': str(self.home), 'CARBON_NO_ANALYTICS': '1', 'HOME': str(self.home),
               'CLAUDE_CONFIG_DIR': str(self.home / 'claude'), 'PATH': f"{self.home / 'bin'}:{os.environ['PATH']}"}
        (self.home / 'serve-port').unlink(missing_ok=True)
        self.process = subprocess.Popen([str(SERVER), '--port', '0'], env=env, start_new_session=True,
                                        stdout=(self.home / 'server.log').open('a'), stderr=subprocess.STDOUT)
        wait_for(lambda: (self.home / 'serve-port').exists() and 'ok' in self.call('atom_list'), 'server start')

    def stop(self):
        if self.process and self.process.poll() is None:
            os.killpg(self.process.pid, signal.SIGKILL)
            self.process.wait()

    def call(self, cmd, **args):
        out = subprocess.run(['node', '-e', JS], input=json.dumps(dict(home=str(self.home), cmd=cmd, args=args)),
                             text=True, capture_output=True, timeout=20)
        return json.loads(out.stdout)

    def ok(self, cmd, **args):
        reply = self.call(cmd, **args)
        assert 'err' not in reply, (cmd, reply)
        return reply.get('ok')

    def refused(self, words, cmd, **args):
        reply = self.call(cmd, **args)
        assert words in json.dumps(reply.get('err', '')), (cmd, reply)

    def atoms(self):
        return self.ok('atom_list')['atoms']

    def atom(self, id):
        return next(a for a in self.atoms() if a['id'] == id)

    def folder(self, id):
        return self.home / 'atoms' / id

    def log(self, session):
        return [json.loads(line) for line in (self.home / f'sessions/{session}.jsonl').read_text().splitlines()]

    def heard(self):
        path = self.home / 'received.jsonl'
        return [json.loads(line)['text'] for line in path.read_text().splitlines()] if path.exists() else []

    def idle(self, session):
        return any(i['sessionId'] == session and i['status'] != 'in_progress' for i in self.ok('list_session_index_items', archived=False))

    def send(self, session, text):
        item = next(i for i in self.ok('list_session_index_items', archived=False) if i['sessionId'] == session)
        return self.call('send_msg', sessionId=session, prompt=text, attachmentPaths=[], harness='claude_code', model=item['model'],
                         effort=item['effort'], permissionMode=item['permissionMode'], fast=False, cwd=item['cwd'],
                         useWorktree=False, isNewSession=False)

def said(events):
    return [e['payload']['text'] for e in events if e['payload']['type'] in ('user_message', 'assistant_text')]

machines = []
try:
    a, b = Machine('a'), Machine('b')
    machines = [a, b]
    id = a.ok('atom_create', name='Scout', look='auto-1', harness='claude_code')
    session = wait_for(lambda: a.atom(id)['sessionId'], 'the Atom')
    wait_for(lambda: a.heard() and a.idle(session), 'the greeting')
    folder = a.folder(id)
    (folder / 'AGENTS.md').write_text('# Scout\n\nWatches releases.\n\n## Standing rules\n- Be brief.\n')
    (folder / 'memory/2026-12-01-release.md').write_text('Ships on Fridays.\n')
    (folder / 'tools').mkdir()
    (folder / 'tools/check.sh').write_text('#!/bin/sh\necho same\n')
    (folder / 'tools/check.sh').chmod(0o755)
    (folder / 'big.bin').write_bytes(os.urandom(7 * 1024 * 1024))
    spec = dict(name='Morning', prompt='Morning brief', schedule=dict(frequency='daily', timezone='UTC', time='09:00:00'), check='./tools/check.sh')
    a.ok('atom_save_routine', atom=id, id=None, spec=spec)
    assert 'err' not in a.send(session, 'remember the blue door')
    wait_for(lambda: any('blue door' in t for t in a.heard()) and a.idle(session), 'the message')
    before = said(a.log(session))

    op = str(uuid.uuid4())
    bundle = a.ok('atom_export', id=id, operation=op)
    assert bundle['left'] == ['big.bin'], bundle['left']
    a.refused('moving to another machine', 'atom_rename', id=id, name='Other')
    a.refused('moving to another machine', 'atom_delete', id=id)
    a.refused('moving to another machine', 'atom_write_memory', id=id, path='memory/x.md', text='late')
    assert 'moving to another machine' in json.dumps(a.send(session, 'late message'))
    a.refused('moving', 'atom_export', id=id, operation=str(uuid.uuid4()))
    a.stop(); a.start()
    assert a.atom(id)['moving']['operation'] == op, 'the hold outlives a restart'
    a.ok('atom_release', id=id, operation=op)
    assert 'moving' not in a.atom(id)
    assert 'err' not in a.send(session, 'still here')
    wait_for(lambda: any('still here' in t for t in a.heard()) and a.idle(session), 'the released Atom')
    print('PASS an Atom held for a move is still, and carries on when the move is called off', flush=True)

    op = str(uuid.uuid4())
    bundle = a.ok('atom_export', id=id, operation=op)
    b.refused('Invalid file', 'atom_import', operation=op, bundle={**bundle, 'files': [dict(path='../../evil', data='')]})
    b.refused('Invalid Atom', 'atom_import', operation=op, bundle={**bundle, 'id': '../evil'})
    assert not b.atoms()
    arrived = b.ok('atom_import', bundle=bundle, operation=op)
    assert b.ok('atom_import', bundle=bundle, operation=op) == arrived, 'a retry finds the same Atom'
    b.refused('already on this machine', 'atom_import', bundle=bundle, operation=str(uuid.uuid4()))
    moved = b.atom(id)
    assert (moved['name'], moved['role'], moved['look']) == ('Scout', 'Watches releases.', 'auto-1'), moved
    assert [r['spec']['name'] if 'spec' in r else r['name'] for r in moved['routines']] == ['Morning']
    there = b.folder(id)
    assert (there / 'memory/2026-12-01-release.md').read_text() == 'Ships on Fridays.\n'
    assert os.access(there / 'tools/check.sh', os.X_OK) and str(there) in (there / 'ATOM.md').read_text()
    history = said(b.log(arrived['sessionId']))
    assert history[:len(before)] == before and not b.heard(), 'the chat arrives whole and nothing is said'
    kept = a.ok('atom_finish', id=id, operation=op)
    assert (pathlib.Path(kept) / 'big.bin').exists() and not folder.exists()
    assert a.ok('atom_finish', id=id, operation=op) is None and not a.atoms()
    assert not (a.home / f'sessions/{session}.jsonl').exists()
    print('PASS an Atom moves with its role, memory, files, routines and chat, once', flush=True)

    assert 'err' not in b.send(arrived['sessionId'], 'what door?')
    wait_for(lambda: any('blue door' in t and 'what door?' in t for t in b.heard()) and b.idle(arrived['sessionId']), 'the first message there')
    b.ok('atom_run_routine', atom=id, id=moved['routines'][0]['id'])
    wait_for(lambda: b.atom(id)['routines'][0]['last'], 'the check')
    assert b.atom(id)['routines'][0]['last']['outcome'] == 'baseline', b.atom(id)['routines'][0]
    op = str(uuid.uuid4())
    bundle = b.ok('atom_export', id=id, operation=op)
    reserved = str(uuid.uuid4())
    assert a.ok('atom_import', bundle=bundle, operation=op, session=reserved)['sessionId'] == reserved
    b.ok('atom_finish', id=id, operation=op)
    assert 'what door?' in said(a.log(reserved)) and a.atom(id)['name'] == 'Scout' and not b.atoms()
    print('PASS it answers there from the old conversation, and moves back', flush=True)
finally:
    for machine in machines:
        machine.stop()
    shutil.rmtree(root, ignore_errors=True)
