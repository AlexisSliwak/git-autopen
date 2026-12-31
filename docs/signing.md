# Find and test a signing key

Open a trusted repository and choose **Signing profile**. The app prepares a draft from Git’s identity, signing format and signing-key settings. It looks for a usable key, favors a matching configured key or an unambiguous email match, and leaves ambiguous choices to you. Compare the **full fingerprint** with a trusted copy before signing. A display name or SSH comment alone cannot identify a key.

1. Use **Fill identity from…** to choose an exact name and email. Search Git settings, history and available OpenPGP user IDs. Enter words from the name, email and source in any order. The **Author**, **Committer** and **Either** counts use the loaded graph. A commit counts once under **Either** even if both roles match. Neither field can be empty. **Trim extra whitespace** removes surrounding whitespace and preserves capitalization and spaces inside the name. **Preview history signing** checks the complete current branch.
2. Choose **OpenPGP** or **SSH**, then select a key. Search by fingerprint, user ID, SSH comment or source. Switching methods remembers each choice in this open draft. Use **Find by fingerprint** before selecting a key, or **Compare fingerprint** to highlight differences in a trusted copy. Spaced OpenPGP digits are accepted. SSH text is case-sensitive. **Copy fingerprint** copies the public fingerprint. **Find local keys** refreshes the list after starting an agent, connecting a device or changing keyrings.
3. Open **Review profile edits** to compare your draft with the saved profile. For a new profile, choose **Review identity edits** to compare with the starting identity and match rule. Restore individual fields as needed. A saved key and its local source restore together. Restoring a field clears the previous test result.
4. Choose **Test signing**. This signs a fixed local test message, verifies it against the selected key and discards the proof. You can run it before entering a name or email. It creates no Git objects, refs or configuration entries.
5. Choose **Save signing profile**. A saved profile is shared across worktrees of this repository. A new signing profile does not enable automatic signing of future commits.
6. Select commits in [History](history.md) or run a branch-wide preview. **Verify** in Details checks a signature against your saved key. A signature badge by itself only indicates that the commit contains a signature header.

To reuse an identity, choose **Copy identity** on the profile or copy the author or committer from an inspected original commit. In **Paste identity…**, enter a single `Name <email>` line. Check the spelling and loaded match counts, then choose **Use identity**. This changes the name and email in the draft and keeps the selected key. In the identity picker, filter by **Loaded history**, **Git identity**, **OpenPGP user IDs** or **Email on selected key** when available.

**Inspect matches** separates the loaded commits into **Author only**, **Committer only** and **Both roles**, with up to three examples per group. Compare the rules and choose **Use this rule** to change your draft. **Compare similar identities** can reveal differences in spelling or capitalization even when some commits already match. Matching for signing always requires the exact name and email.

**Search keys** lists keys across both methods. Narrow the results by availability, source, Git default or an email on an OpenPGP key. Filters appear when they can narrow the list. **Show key details** reveals additional user IDs and highlights fingerprint differences from the draft. If a fingerprint matches another usable local key, you can select it explicitly. Compare the full value with a trusted copy before testing it.

If the profile changed in another worktree or installation, compare the saved identity and key with your edits. **Keep my edits** leaves the draft open for review. Select a trusted local signer again if the previous selection belonged to the old profile. **Reload profile** asks before discarding your changes and reads the current values from Git.

If a save was interrupted, Git Autopen checks the repository configuration. If the app cannot confirm the result, export your draft from **Overview → Export draft** and review the saved profile and key before retrying.

## Review a branch before signing

After **Preview history signing**, choose **Inspect commits**. Filter by action or start typing the original commit ID. The list shows parent commits first, with 50 entries per page. Select a row to check the author, committer and message. The **Profile match** label identifies an exact identity match under the preview’s rule. You can copy either identity, one ID, the IDs on the page or all matching IDs that fit on the clipboard. After signing, **Inspect original commits** still refers to the old IDs.

Use **Original ID** to filter the listed commits immediately. For **Message**, **Author** or **Committer**, type a query and press Enter. The app searches Git from the original tip in pages, then shows only listed commits from the plan in their original order. A Git hit can be outside the plan. Choose **Find more** when available, even if the first page has no listed commits. **Restart search** starts over from that tip.

Type a match number and press Enter to jump within the filtered list. With the list focused, use J and K to move and Ctrl+C (⌘C on macOS) to copy the current ID. In a list of several commits, press V after the details load to toggle **Viewed**. Press N or Shift+N to move to the next or previous unviewed entry. **Hide viewed** narrows the list. A new preview clears these marks. If a detail read fails, retry it before marking that entry.

- **First signature** signs a matching unsigned commit.
- **Replace signature** replaces a signature that did not verify with the selected key. It may still be valid with another key. **Inspect replacements** opens this list directly. Cancel to keep those signatures.
- **Re-sign** renews a verified signature because a parent ID changes.
- **Recreate only** updates parent IDs in an unsigned commit outside the matching identity.

The review lists up to 10,000 entries per action, including when you search. Totals and the check at Apply cover the whole plan, including IDs beyond this limit. Changing a filter leaves the plan intact. If a signing decision changes, review a new preview before applying.

## OpenPGP

Git Autopen checks user-level Git program preferences, executables on the desktop process’s PATH and known installation directories. If the first keyring has no usable key, automatic discovery tries other installations. **Browse** selects one GnuPG executable explicitly. The desktop picker supports Unicode paths.

Choose the full 40- or 64-hex **primary fingerprint**, even if a signing subkey will do the work. A certification-only or offline primary works when a valid signing subkey has usable secret material. GnuPG handles smart cards and passphrase prompts. Revoked, disabled, expired and unavailable keys are marked in the list.

| Symptom | What to check |
| --- | --- |
| Signing works in a terminal and the desktop reports `No secret key` | The two processes may see different GnuPG installations or homes. Compare the displayed executable, the account, `GNUPGHOME` and the primary fingerprint. Select **Browse** if needed. This [Windows desktop report](https://github.com/desktop/desktop/issues/18015) shows the symptom. |
| A terminal or pinentry error appears, or there is no prompt | Use a graphical pinentry in the desktop session. Check for a prompt behind the app. If you changed the agent configuration, reload it through your GnuPG tools and test again. See [GnuPG agent options](https://www.gnupg.org/documentation/manuals/gnupg/Agent-Options.html) and [VS Code’s desktop signing guidance](https://github.com/microsoft/vscode/wiki/Commit-Signing). |
| The key is listed but signing fails | Connect the card, unlock the agent, and inspect the signing subkey’s capabilities and expiry. A successful listing cannot prove the device will approve a signature. Multiple configured `local-user` entries can also produce multiple signatures, which Git Autopen refuses. |
| The signature verifies locally but GitHub reports an email mismatch | Check the commit’s **committer** email, including historical aliases or a private GitHub email. It needs to match a GPG user ID and a verified address on your account. The profile’s Author matching rule selects commits independently of GitHub’s check. See [GitHub’s email verification guide](https://docs.github.com/en/authentication/troubleshooting-commit-signature-verification/using-a-verified-email-address-in-your-gpg-key). |

## SSH

Expand **OpenSSH and agent status** to see the selected client. Git Autopen skips older clients that lack the signing, verification or principal lookup commands Git needs. On Windows, when no socket is specified, it tries native OpenSSH first and looks for the matching agent client alongside it. Git for Windows can ship a separate client that sees a different agent. See this [Windows agent report](https://github.com/bitwarden/clients/issues/13369).

Use an OpenSSH client with [SSH signature support](https://man.openbsd.org/ssh-keygen). Git Autopen asks the agent for public identities, reads ordinary `.pub` files directly under your home `.ssh` directory and checks the public counterpart of a user-level Git signing-key path. It considers up to 256 candidates and ignores private-key files, symlinks, multiline key lists and unsupported public-key formats. An agent key wins over a duplicate file. A complete pair wins over a public-only copy.

- **Private key in an agent**. Start or unlock the agent before refreshing. On Unix, the desktop needs access to its `SSH_AUTH_SOCK`. When it is unset, Git Autopen checks standard 1Password and Bitwarden sockets on Linux and macOS, including Bitwarden’s Snap, Flatpak and App Store locations. It uses the first socket found. An explicitly empty value disables agent discovery. A per-host `IdentityAgent` setting for SSH connections may not reach a signing process. See [1Password’s client compatibility notes](https://developer.1password.com/docs/ssh/agent/compatibility/) and [Bitwarden’s SSH agent guide](https://bitwarden.com/help/ssh-agent/).
- **Key pair on disk**. Choose the `.pub` file next to its private counterpart, such as `team.pub` next to `team`. Only OpenSSH opens the private key for signing. If your agent already holds the same key, it signs instead of the file. On Linux and macOS, OpenSSH can unlock the pair once for a batch of commits in a private agent. That agent stops when signing ends and is not available to other programs. If it cannot start, OpenSSH opens the file for each commit. If the file is encrypted, use an agent or graphical askpass helper. A desktop process may have no terminal to collect a passphrase, as in [this SSH signing report](https://github.com/desktop/desktop/issues/17284).
- **Public key only**. If your agent holds the private key, **Choose .pub…** recognizes its public counterpart even outside `~/.ssh`. Otherwise load the matching private key into the agent with your SSH tools, then refresh. [OpenSSH’s ssh-add manual](https://man.openbsd.org/ssh-add) covers identity loading and listing. Hardware-backed keys may require a touch or PIN. Keep the app open during the prompt.
- **Different environments**. A key, socket or executable available inside WSL may be unavailable to a Windows desktop process. Use the agent and public file accessible to the OS running Git Autopen. Verify the selected source and test it there.

SSH signatures use the `git` namespace. The saved profile pins a public key and a case-sensitive SHA-256 fingerprint. Git Autopen verifies Ed25519, RSA and ECDSA commit signatures in the engine. If Git has a `gpg.ssh.revocationFile` setting, OpenSSH also checks the pinned key against the revocation list or KRL once for each operation. A revoked key or unreadable revocation file prevents successful verification and publication of new signatures. OpenSSH verifies hardware-backed and other SSH key types using a temporary allowed-signers file for the selected key. **Test signing** checks that you can sign a message with the key. It does not check the repository’s revocation policy. Your Git trust files and global settings stay unchanged. If the selected public file has changed, reselect the key and verify the fingerprint.

If you move a key pair, choose the matching key at its new location or select the new `.pub` file. Finding the same fingerprint does not change the saved path. Check the source, compare the fingerprint, test signing and save the profile again. Do the same when switching between an agent and a file.

## If discovery stalls

An agent can stop answering even while its socket exists, as in this [SSH agent report](https://github.com/bitwarden/clients/issues/19653). The app limits how long it waits for key listings so other available keys can still appear. Unlock or restart the affected agent and choose **Find local keys**. These listing deadlines do not interrupt an actual signing prompt.

## Register or transfer a key

**Copy public key** puts the selected public OpenPGP block or SSH public line on your clipboard. Review what you share. The app does not upload keys or commits. On GitHub, add the public key to your account for signing. Even if an SSH key is already used for authentication, GitHub needs a separate [signing-key registration](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/adding-a-new-ssh-key-to-your-github-account). Local verification and [GitHub’s verification status](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification) answer different questions.

**Export saved profile** transfers an identity, fingerprint and match rule. A GPG export includes an executable hint. An SSH export contains neither key bytes nor file paths. Import opens an editable draft. Select a trusted local signer and test it on the destination machine. Keep the JSON private because it contains your identity and may reveal a local path.

Return to [history editing](history.md) or [backup and recovery](../README.md#scope-and-recovery).
