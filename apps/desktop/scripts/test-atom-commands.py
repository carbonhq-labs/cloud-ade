"""Live check of `carbon atom` against two scratch servers and a stand-in agent.

Build both binaries first:
  (cd src-tauri && cargo build --no-default-features --features serve --bin carbon-serve)
  (cd ../cli && cargo build)
then run `python3 scripts/test-atom-commands.py` from apps/desktop.
"""
import json, os, pathlib, pty, shutil, signal, socket, subprocess, sys, tempfile, time, uuid

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[2]
SERVER = ROOT / 'apps/desktop/src-tauri/target/debug/carbon-serve'
CLI = ROOT / 'apps/cli/target/debug/carbon'
home = pathlib.Path(tempfile.mkdtemp(prefix='atom-cli-'))
far = home / 'far'
for path in [home / 'bin', home / 'sessions', home / 'repo', far]:
    path.mkdir()

ids = {name: str(uuid.uuid4()) for name in ['manual', 'bypass']}
modes = dict(manual='manual', bypass='bypassPermissions')
(home / 'sessions/index.json').write_text(json.dumps([
    dict(sessionId=ids[name], harness='claude_code', cwd=str(home / 'repo'), projectPath=str(home / 'repo'), branch='main', worktreeName=None,
         title=name, titleLocked=True, model='sonnet', effort='high', permissionMode=mode, fast=False, status='idle',
         created='2026-12-12T12:00:00Z', modified='2026-12-12T12:00:00Z', archived=False, pinned=False, parentSessionId=None)
    for name, mode in modes.items()]))
fake = home / 'bin/claude'
fake.write_text(f'#!{sys.executable}\n' + (HERE / 'fixtures/ceiling-claude.py').read_text())
fake.chmod(0o755)
shutil.copy(CLI, home / 'bin/carbon')
env = {**os.environ, 'CARBON_HOME': str(home), 'CARBON_NO_ANALYTICS': '1', 'CLAUDE_CONFIG_DIR': str(home / 'claude'), 'HOME': str(home),
       'PATH': f"{home / 'bin'}:{os.environ['PATH']}"}
for leaked in ['CARBON_SESSION_ID', 'CARBON_ENDPOINT']:
    env.pop(leaked, None)


def wait_for(check, what, seconds=30):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        try:
            if found := check():
                return found
        except (OSError, ValueError, KeyError):
            pass
        time.sleep(0.05)
    raise AssertionError(f"timed out: {what}\n{(home / 'server.log').read_text()[-3000:]}")


def request(data, at=home):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(30)
        sock.connect(str(at / 'carbon.sock'))
        sock.sendall((json.dumps(data) + '\n').encode())
        return json.loads(sock.makefile().readline())


def lines(path):
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def terminal(*args, fails=None):
    done = subprocess.run([str(CLI), *args], env={**env, 'CARBON_ENDPOINT': str(home / 'carbon.sock')}, text=True, capture_output=True,
                          stdin=subprocess.DEVNULL, timeout=60)
    if fails:
        assert done.returncode and fails in done.stderr, (args, done)
        return done.stderr
    assert done.returncode == 0, (args, done)
    return done.stdout


def typed(answer, *args):
    """Runs the CLI on a terminal of its own and types `answer`."""
    pid, fd = pty.fork()
    if pid == 0:
        os.execve(str(CLI), [str(CLI), *args], {**env, 'CARBON_ENDPOINT': str(home / 'carbon.sock')})
    said = b''
    while b'[y/N]' not in said:
        said += os.read(fd, 4096)
    os.write(fd, answer.encode() + b'\n')
    code = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
    os.close(fd)
    return said.decode(), code


def agent(session, command, fails=None):
    """Has the agent of `session` run `command` as its own child."""
    tag = uuid.uuid4().hex
    sent = request(dict(v=6, cmd='send_message', sessionId=ids[session], prompt=f'RUN {tag} {command}'))
    assert sent.get('status') != 'error', sent
    ran = wait_for(lambda: next((r for r in lines(home / 'ran.jsonl') if r['tag'] == tag), None), command)
    assert (ran['code'] != 0 and fails in ran['err']) if fails else ran['code'] == 0, ran


def atoms(*machine):
    return {row['name']: row for row in json.loads(terminal(*machine, 'atom', 'ls', '--json'))['atoms']}


def opened(row, at=home):
    """The first prompt an Atom's chat holds, and the mode its agent was started in."""
    log = at / f"sessions/{row['sessionId']}.jsonl"
    prompt = wait_for(lambda: next((e['payload'] for e in lines(log) if e['payload']['type'] == 'user_message'), None), 'the first prompt')
    spawn = wait_for(lambda: next((s for s in lines(at / 'spawns.jsonl') if s['id'] == row['sessionId']), None), 'its agent')
    return prompt, spawn['args'][spawn['args'].index('--permission-mode') + 1]


def serve(at):
    return subprocess.Popen([str(SERVER), '--port', '0'], env={**env, 'CARBON_HOME': str(at)}, stdout=(at / 'server.log').open('a'),
                            stderr=subprocess.STDOUT, start_new_session=True)


servers = [serve(home), serve(far)]
try:
    for at in [home, far]:
        wait_for(lambda: request(dict(v=6, cmd='list_sessions', all=True), at).get('status') == 'listed', 'a server')
    port = wait_for(lambda: (far / 'serve-port').read_text().split()[0], 'its port')
    terminal('machine', 'add', '--token-file', str(far / 'serve-token'), 'far', f'ws://127.0.0.1:{port}')

    id = terminal('atom', 'new', 'Plain').strip()
    plain = atoms()['Plain']
    assert (plain['id'], plain['role'], plain['permissionMode'], plain['harness']) == (id, '', 'auto', 'claude_code'), plain
    prompt, mode = opened(plain)
    assert mode == 'auto' and 'ask what they want you to do' in prompt['text'] and prompt['from']['title'] == 'Carbon', prompt
    print('PASS a bare new Atom opens as one made in the app', flush=True)

    terminal('atom', 'new', 'Scout', '--role', 'Watches our PRs', '--prompt', 'List what is open', '--look', 'halo-teal')
    scout = atoms()['Scout']
    assert scout['role'] == 'Watches our PRs', scout
    assert (home / 'atoms' / scout['id'] / 'AGENTS.md').read_text() == '# Scout\n\nWatches our PRs\n\n## Standing rules\n'
    assert next(a for a in json.loads((home / 'atoms.json').read_text())['atoms'] if a['name'] == 'Scout')['look'] == 'halo-teal'
    prompt, _ = opened(scout)
    assert prompt['text'].startswith('List what is open') and not prompt.get('from'), prompt
    print('PASS a role, a first message and a look are kept, and the message reads as the user\'s', flush=True)

    terminal('atom', 'new', 'scout', fails='already an Atom named Scout')
    terminal('atom', 'new', 'Bad', '--role', 'One\nTwo', fails='on one line')
    terminal('atom', 'new', 'Bad', '--look', 'halo-puce', fails='<shape>-<color>')
    terminal('atom', 'new', 'Bad', '--model', 'nonesuch', fails='unknown model')
    terminal('atom', 'rename', 'Plain', 'Scout', fails='already an Atom named Scout')
    assert sorted(atoms()) == ['Plain', 'Scout']
    terminal('atom', 'rename', 'Plain', 'Ranger')
    assert atoms()['Ranger']['id'] == id
    print('PASS a taken name and bad values are refused with nothing left behind', flush=True)

    # A name that is another Atom's id prefix names neither.
    prefix = id[:13]
    terminal('atom', 'new', prefix)
    terminal('atom', 'rm', prefix, '--yes', fails='use its id')
    lookalike = atoms()[prefix]['id']
    said, code = typed('y', 'atom', 'rm', lookalike)
    assert code == 0 and f'Delete "{prefix}"' in said, said
    assert 'Ranger' in atoms() and prefix not in atoms()
    print('PASS a name that looks like an id never deletes the other Atom', flush=True)

    # An Atom renames itself in AGENTS.md, which frees the name it was made with.
    (home / 'atoms' / id / 'AGENTS.md').write_text('# Live\n\nRenamed itself.\n\n## Standing rules\n')
    terminal('atom', 'new', 'Ranger')
    terminal('atom', 'new', 'Ranger', fails='already an Atom named Ranger')
    assert sorted(atoms()) == ['Live', 'Ranger', 'Scout'], atoms()
    print('PASS a freed name is taken once, as asked', flush=True)

    roster = home / 'atoms/roster.md'
    roster.unlink()
    roster.mkdir()
    terminal('atom', 'new', 'Kept', '--prompt', 'Keep this')
    assert opened(atoms()['Kept'])[0]['text'].startswith('Keep this')
    roster.rmdir()
    print('PASS a roster that cannot be written costs no first message', flush=True)

    agent('manual', 'carbon atom new Narrow --prompt "Say hi"')
    prompt, mode = opened(atoms()['Narrow'])
    assert mode == 'manual', mode
    assert prompt['from']['sessionId'] == ids['manual'] and ids['manual'] in prompt['text'], prompt
    agent('manual', 'env -u CARBON_SESSION_ID carbon atom new Unclaimed')
    assert opened(atoms()['Unclaimed'])[1] == 'manual'
    agent('bypass', 'carbon atom new Usual')
    assert opened(atoms()['Usual'])[1] == 'auto'
    agent('manual', 'carbon atom ls')
    print('PASS an Atom made by an agent opens no freer than that agent', flush=True)

    for command in ['carbon atom rm Scout --yes', 'env -u CARBON_SESSION_ID carbon atom rm Scout --yes']:
        agent('bypass', command, fails='Only the user can delete an Atom')
    terminal('atom', 'rm', 'Scout', fails='--yes')
    assert 'Scout' in atoms()
    terminal('atom', 'rm', 'Scout', '--yes')
    assert 'Scout' not in atoms() and not (home / 'atoms' / scout['id']).exists()
    print('PASS only a terminal deletes, and only once confirmed', flush=True)

    agent('manual', 'carbon --machine far atom new Remote --role "Far away" --prompt "Say hi"')
    remote = atoms('--machine', 'far')['Remote']
    assert 'Remote' not in atoms() and remote['role'] == 'Far away', remote
    prompt, mode = opened(remote, far)
    assert mode == 'manual' and prompt['from']['sessionId'] == ids['manual'] and prompt['from']['machine'], (prompt, mode)
    agent('bypass', 'carbon --machine far atom rm Remote --yes', fails='Only the user can delete an Atom')
    terminal('--machine', 'far', 'atom', 'rm', 'Remote', '--yes')
    assert not atoms('--machine', 'far')
    print('PASS the same rules hold on another machine', flush=True)

    # A server stopped before the first chat exists opens it again, in the mode it was made with.
    narrow = atoms()['Narrow']
    os.killpg(servers[0].pid, signal.SIGKILL)
    servers[0].wait()
    index = home / 'sessions/index.json'
    index.write_text(json.dumps([row for row in json.loads(index.read_text()) if row['sessionId'] != narrow['sessionId']]))
    spawned = len(lines(home / 'spawns.jsonl'))
    servers[0] = serve(home)
    again = wait_for(lambda: next((s for s in lines(home / 'spawns.jsonl')[spawned:] if s['id'] == narrow['sessionId']), None), 'the reopened chat')
    assert again['args'][again['args'].index('--permission-mode') + 1] == 'manual', again
    print('PASS a chat opened again at start keeps its narrower mode', flush=True)
finally:
    for server in servers:
        if server.poll() is None:
            os.killpg(server.pid, signal.SIGKILL)
            server.wait()
    if os.environ.get('KEEP'):
        print(home)
    else:
        shutil.rmtree(home, ignore_errors=True)
