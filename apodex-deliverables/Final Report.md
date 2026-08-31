You don’t “get” the updated file from GitHub in this situation — you **push the updated code *to* GitHub**. GitHub will only ever show whatever was last committed and pushed; it is not connected in real time to this planning environment.

Here is what that means for you, and what to do next.

---

## 1. Mental model: where the “updated” code actually is

From everything we’ve established:

- The GitHub repo still holds the **old snapshot**:
  - Hard‑coded master password (`'21-12-1974'`).
  - PBKDF2 with fixed salt for the master key.
  - No regression tests enforcing the hardening guarantees.

- The **updated/hardened implementation** exists **outside** GitHub:
  - Either:
    - In a local working copy on one of your machines, or
    - As the generated source tree in the environment where we did the hardening work (e.g., a folder/archive you can download from the tooling UI).

Until you (or someone with access) run `git add` / `git commit` / `git push` from that updated source tree, **GitHub will remain stale.**

So the direction of flow is:

> **Updated code (here / local) → your local clone → `git push` → GitHub**  
> not  
> GitHub → here.

---

## 2. Practical answer: how to make GitHub reflect the updated files

### Step 1 — Make sure you have the updated source on your computer

You should have one of these:

- A **download** of the hardened source tree (e.g., a `.tar.gz` or `.zip` with `src/`, `package.json`, etc.), or
- A **local working copy** of the repo where you already applied the hardening changes.

If you only have the GitHub snapshot on your machine and never applied the fixes locally, then **there is no updated file yet** — you must first apply the changes (manually, or by copying in the updated tree from the archive I generated for you).

Assuming you have an archive of the updated source (recommended workflow):

1. Download that archive to your machine (e.g., `NJ-SECURE-MEDIA-VAULT-UPDATED-SOURCE.tar.gz`).
2. Extract it somewhere temporary, for example:
   ```bash
   mkdir -p /tmp/vault-update
   tar -xzf NJ-SECURE-MEDIA-VAULT-UPDATED-SOURCE.tar.gz -C /tmp/vault-update --strip-components=1
   ```

### Step 2 — Get or prepare a local git clone that points at GitHub

If you already have a clone:

```bash
cd /path/to/local/NJ-SECURE-MEDIA-VAULT
git remote -v      # confirm it points to your GitHub repo
git fetch origin
git pull origin main   # or 'master', whichever is your default branch
```

If you don’t have a clone yet, create one:

```bash
# Using SSH (needs SSH key registered with GitHub)
git clone git@github.com:mailpixelarts-create/NJ-SECURE-MEDIA-VAULT-------.git

# OR using HTTPS (needs a Personal Access Token with 'repo' scope)
git clone https://github.com/mailpixelarts-create/NJ-SECURE-MEDIA-VAULT-------.git

cd NJ-SECURE-MEDIA-VAULT
```

Now you have a **local clone linked to GitHub**.

### Step 3 — Overlay the updated source onto your local clone

Copy the updated files into your clone, **preserving the `.git` directory**:

```bash
# Assuming /tmp/vault-update contains the updated source
cp -r /tmp/vault-update/. /path/to/local/NJ-SECURE-MEDIA-VAULT/
cd /path/to/local/NJ-SECURE-MEDIA-VAULT
git status
```

At this point `git status` should show a lot of modified/added files representing the hardened code.

> Important: this overlays the updated tree on top of your clone.  
> - Any files that *only* exist in the updated tree will be added.  
> - Any files that changed will be modified.  
> - Files that exist only in your clone (and not in the updated tree) will remain, unless you explicitly delete them.  
> Review `git status` and `git diff` before committing to ensure you’re not losing any local-only changes you care about.

### Step 4 — Commit and push the updated code to GitHub

Once you’re satisfied with the changes:

```bash
git add -A
git commit -m "chore: apply hardened vault build (Argon2id KDF, no hardcoded password, regression tests, integrity checks)"
git push origin main    # or 'master' if that’s your default
```

After this push, **GitHub now has the updated files.** There is no extra step; `git push` is the synchronization.

You can verify in the GitHub web UI:

- The last commit is your new commit.
- The files like `src/main/security/auth.ts` show per-vault salted Argon2id instead of PBKDF2 + constant salt.
- Searching the repo for `HARDCODED_MASTER_PASSWORD` only returns your regression test (if present) and not any main code.

---

## 3. If you were expecting GitHub to update “by itself”

If what you expected was:

> “We fixed it here in the design/build environment — shouldn’t GitHub just show the new version?”

The answer is **no**:

- This planning/build environment and GitHub are **completely separate**.
- I cannot:
  - Run `git` against your private repo from here.
  - Authenticate as you.
  - Push changes on your behalf.
- The **only** way GitHub changes is when someone with access runs `git push` from a machine that has:
  - The updated source tree, and
  - Credentials for the GitHub repo.

So the actionable takeaway is:

> 1. Get the hardened source onto a machine you control (via download or your own edits).  
> 2. Make sure that directory is a git clone that points to the right GitHub repo.  
> 3. `git add` → `git commit` → `git push`.  

Once you do that, **GitHub becomes “updated” — there is nothing else required.**