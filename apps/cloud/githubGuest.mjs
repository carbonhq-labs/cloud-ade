const release = "2.108.0";
const sha256 = "09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e";

/**
 * Signs git and gh in on a machine as the person who owns it. Both ask Carbon for the login each time they need it,
 * so it is never written to the machine and stops working once GitHub is disconnected.
 */
export const installGithub = String.raw`
import hashlib, io, json, os, shlex, shutil, subprocess, tarfile, urllib.request
from pathlib import Path
home = Path.home()
bin = home / ".local/bin"
bin.mkdir(parents=True, exist_ok=True)
def script(name, text):
    target = bin / name
    draft = bin / ("." + name + ".new")
    draft.write_text("#!/bin/sh\n" + text)
    draft.chmod(0o755)
    os.replace(draft, target)
script("carbon-github-login", """printf 'Authorization: Bearer %s\\n' "$(cat "$HOME/.carbon-gateway")" |
  curl -qfsS --max-time 20 --retry 3 --retry-all-errors -H @- http://127.0.0.1:7412/github-login
""")
script("git-credential-carbon", """test "$1" = get || exit 0
login=$("$HOME/.local/bin/carbon-github-login") || exit 1
printf 'username=x-access-token\\npassword=%s\\n' "$login"
""")
def git(*args):
    subprocess.run(["git", "config", "--global", *args], check=True)
helper = "credential.https://github.com.helper"
git("--replace-all", helper, "")
git("--add", helper, str(bin / "git-credential-carbon"))
git("url.https://github.com/.insteadOf", "git@github.com:")
elsewhere = os.pathsep.join(p for p in (os.environ.get("PATH") or os.defpath).split(os.pathsep) if Path(p) != bin)
gh = shutil.which("gh", path=elsewhere)
if not gh:
    gh = str(home / ".local/share/carbon-gh/gh")
    if not Path(gh).exists():
        name = "gh_${release}_linux_amd64"
        with urllib.request.urlopen("https://github.com/cli/cli/releases/download/v${release}/" + name + ".tar.gz", timeout=60) as r:
            data = r.read()
        if hashlib.sha256(data).hexdigest() != "${sha256}":
            raise SystemExit("Unexpected gh download.")
        Path(gh).parent.mkdir(parents=True, exist_ok=True)
        with tarfile.open(fileobj=io.BytesIO(data)) as archive:
            Path(gh).write_bytes(archive.extractfile(name + "/bin/gh").read())
        Path(gh).chmod(0o755)
script("gh", """test -n "$GH_TOKEN" || GH_TOKEN=$("$HOME/.local/bin/carbon-github-login" 2>/dev/null)
export GH_TOKEN
exec """ + shlex.quote(gh) + """ "$@"
""")
user = json.loads(subprocess.run([bin / "gh", "api", "user"], check=True, capture_output=True, timeout=30).stdout)
git("user.name", user.get("name") or user["login"])
git("user.email", str(user["id"]) + "+" + user["login"] + "@users.noreply.github.com")`;
