const SECTIONS_RUNNING_NOTHING: ReadonlySet<string> = new Set(
  "advice alias browser bundle color extensions fsck gitcvs gitweb gui guitool gvfs help imap instaweb man pager pretty sendemail sideband web".split(
    " ",
  ),
);

const REVIEWED_TO_GIT_2_56: ReadonlySet<string> = new Set(
  `
add: ignoreerrors usebuiltin
am: keepcr messageid threeway
apply: ignorewhitespace whitespace
attr: tree
author: email name
bitmappseudomerge: decay maxmerges pattern samplerate stablesize stablethreshold threshold
blame: blankboundary coloring date ignorerevsfile markignoredlines markunblamablelines showemail
  showroot
branch: autosetupmerge autosetuprebase deletemerged description merge mergeoptions pushremote
  rebase remote sort
checkout: defaultremote guess thresholdforparallelism workers
clean: requireforce
clone: defaultremotename filtersubmodules rejectshallow
column: branch clean status tag ui
commit: cleanup gpgsign status template verbose
commitgraph: changedpaths changedpathsversion generationversion maxnewfilters readchangedpaths
committer: email name
completion: commands
core: abbrev alternaterefscommand alternaterefsprefixes askpass attributesfile autocrlf bare
  bigfilethreshold checkroundtripencoding checkstat commentchar commentstring commitgraph
  compression configlocktimeout createobject deltabasecachelimit editor eol excludesfile
  filemode filesreflocktimeout fsmonitor fsmonitorhookversion fsync fsyncmethod fsyncobjectfiles
  gitproxy hidedotfiles hookspath ignorecase ignorestat lockfilepid logallrefupdates
  loosecompression maxtreedepth multipackindex notesref packedgitlimit packedgitwindowsize
  packedrefstimeout pager precomposeunicode prefersymlinkrefs preloadindex protecthfs
  protectntfs quotepath repositoryformatversion restrictinheritedhandles safecrlf
  sharedrepository sparsecheckout sparsecheckoutcone splitindex sshcommand symlinks trustctime
  unsetenvvars untrackedcache usereplacerefs warnambiguousrefs whitespace worktree
credential: * helper interactive protectprotocol sanitizeprompt usehttppath username
credentialcache: ignoresighup
credentialstore: locktimeoutms
diff: algorithm autorefreshindex binary cachetextconv colormoved colormovedws command context
  dirstat dstprefix external guitool ignoresubmodules indentheuristic interhunkcontext
  mnemonicprefix noprefix orderfile relative renamelimit renames srcprefix statgraphwidth
  statnamewidth submodule suppressblankempty textconv tool trustexitcode wordregex
  wserrorhighlight xfuncname
difftool: cmd guidefault path prompt trustexitcode
fastimport: unpacklimit
feature: * experimental manyfiles
fetch: all bundlecreationtoken bundleuri followremotehead fsckobjects negotiationalgorithm
  output parallel prune prunetags recursesubmodules showforcedupdates unpacklimit
  writecommitgraph
filter: clean process required smudge
format: attach cc commitlistformat coverfromdescription coverletter encodeemailheaders
  filenamemaxlength forceinbodyfrom from headers mboxrd noprefix notes numbered outputdirectory
  pretty signature signaturefile signoff subjectprefix suffix thread to useautobase
fsmonitor: allowremote socketdir
gc: aggressivedepth aggressivewindow auto autodetach autopacklimit bigpackthreshold cruftpacks
  logexpiry maxcruftsize packrefs pruneexpire recentobjectshook reflogexpire
  reflogexpireunreachable repackfilter repackfilterto rerereresolved rerereunresolved
  worktreepruneexpire writecommitgraph
gpg: allowedsignersfile defaultkeycommand format mintrustlevel program revocationfile
grep: column extendedregexp fallbacktonoindex fullname linenumber patterntype threads
hook: command enabled event jobs parallel
http: * cookiefile curloptresolve delegation emptyauth extraheader followredirects
  keepalivecount keepaliveidle keepaliveinterval lowspeedlimit lowspeedtime maxrequests
  maxretries maxretrytime minsessions noepsv pinnedpubkey postbuffer proactiveauth proxy
  proxyauthmethod proxysslcainfo proxysslcert proxysslcertpasswordprotected proxysslkey
  retryafter savecookies schannelcheckrevoke schannelusesslcainfo sslbackend sslcainfo sslcapath
  sslcert sslcertpasswordprotected sslcerttype sslcipherlist sslkey sslkeytype ssltry sslverify
  sslversion useragent version
i18n: commitencoding logoutputencoding
include: path
includeif: path
index: maxpathlen recordendofindexentries recordoffsettable skiphash sparse threads version
init: defaultbranch defaultobjectformat defaultrefformat defaultsubmodulepathconfig templatedir
interactive: difffilter singlekey
log: abbrevcommit date decorate diffmerges excludedecoration follow graphcolors graphindent
  initialdecorationset mailmap showroot showsignature
lsrefs: unborn
mailinfo: scissors
mailmap: blob file
maintenance: auto autodetach batchsize enabled schedule splitfactor strategy
merge: autostash branchdesc conflictstyle defaulttoupstream directoryrenames driver ff guitool
  log name recursive renamelimit renames renormalize stat suppressdest tool verbosity
  verifysignatures
mergetool: cmd guidefault hasoutput hideresolved keepbackup keeptemporaries layout path prompt
  trustexitcode useautomerge writetotemp
notes: * displayref mergestrategy rewritemode rewriteref
pack: allowpackreuse compression deltacachelimit deltacachesize depth indexversion island
  islandcore packsizelimit preferbitmaptips readreverseindex threads usebitmapboundarytraversal
  usebitmaps usepathwalk usesparse window windowmemory writebitmaphashcache
  writebitmaplookuptable writereverseindex
promisor: acceptfromserver acceptfromserverurl advertise checkfields quiet sendfields
  storefields
protocol: allow version
pull: autostash ff octopus rebase twohead
push: autosetupremote default followtags gpgsign negotiate pushoption recursesubmodules
  usebitmaps useforceifincludes
rebase: abbreviatecommands autosquash autostash backend forkpoint instructionformat
  maxlabellength missingcommitscheck rebasemerges reschedulefailedexec stat updaterefs
receive: advertiseatomic advertisepushoptions autogc certnonceseed certnonceslop
  denycurrentbranch denydeletecurrent denydeletes denynonfastforwards fsckobjects hiderefs
  keepalive maxinputsize procreceiverefs shallowupdate unpacklimit updateserverinfo
reftable: blocksize geometricfactor indexobjects locktimeout restartinterval
remote: advertisedas fetch followremotehead mirror negotiationinclude negotiationrestrict
  partialclonefilter promisor proxy proxyauthmethod prune prunetags push pushdefault pushurl
  receivepack serveroption skipdefaultupdate skipfetchall tagopt uploadpack url vcs
remotes: *
repack: cruftdepth cruftthreads cruftwindow cruftwindowmemory midxmustcontaincruft
  midxnewlayerthreshold midxsplitfactor packkeptobjects updateserverinfo usedeltabaseoffset
  usedeltaislands writebitmaps
replay: refaction
rerere: autoupdate enabled
revert: reference
safe: barerepository directory
sequence: editor
showbranch: default
sparse: expectfilesoutsideofpatterns
splitindex: maxpercentchange sharedindexexpire
ssh: variant
stash: index showincludeuntracked showpatch showstat
status: aheadbehind branch comparebranches displaycommentprefix relativepaths renamelimit
  renames short showstash showuntrackedfiles submodulesummary
submodule: active alternateerrorstrategy alternatelocation branch fetchjobs
  fetchrecursesubmodules gitdir ignore propagatebranches recurse update url
tag: forcesignannotated gpgsign sort
tar: umask
trace2: configparams destinationdebug envvars eventbrief eventnesting eventtarget maxfiles
  normalbrief normaltarget perfbrief perftarget
trailer: cmd command ifexists ifmissing key separators where
transfer: advertiseobjectinfo advertisesid bundleuri credentialsinurl fsckobjects hiderefs
  unpacklimit
uploadarchive: allowunreachable
uploadpack: allowanysha1inwant allowfilter allowreachablesha1inwant allowrefinwant
  allowtipsha1inwant hiderefs keepalive packobjectshook
uploadpackfilter: allow maxdepth
url: insteadof pushinsteadof
user: email name signingkey useconfigonly
versionsort: suffix
worktree: guessremote userelativepaths
`
    .trim()
    .split(/\n(?! )/)
    .flatMap((line) => {
      const [section = "", names = ""] = line.split(": ");
      return names.split(/\s+/).map((name) => `${section}.${name}`);
    }),
);

const withoutSubsection = (key: string): string => {
  const lower = key.toLowerCase();
  return `${lower.slice(0, lower.indexOf("."))}.${lower.slice(lower.lastIndexOf(".") + 1)}`;
};

const sectionOf = (shape: string): string => shape.slice(0, shape.indexOf("."));

/**
 * Whether Gram has yet to look at what git does with `key`, if it is one of git's at all. Reviewed
 * are the keys `git help --config` lists up to Git 2.56, without their subsection (`*` stands for
 * any name): those that name a program are seen to by `neutralValue` or `guardFor`, and a newer
 * git's must be before it is added. A whole section is when its keys are data, belong to a command
 * Gram never starts, or are all switched off (`pager`); `gvfs` is Microsoft's git's.
 */
export const isUnreviewed = (key: string): boolean => {
  if (/^(?:fetch|receive)\.fsck\./i.test(key)) return false;
  const shape = withoutSubsection(key);
  return !SECTIONS_RUNNING_NOTHING.has(sectionOf(shape)) && !REVIEWED_TO_GIT_2_56.has(shape);
};

/** The keys a git reads, by its own word (`git help --config`), as `readsKey` asks after them. */
export const parseKnownKeys = (out: string): ReadonlySet<string> =>
  new Set(
    out
      .split(/\r?\n/)
      .filter((line) => /^[a-z0-9-]+\.\S+$/i.test(line))
      .filter((line) => !/^(?:fetch|receive)\.fsck\./i.test(line))
      .map((line) => withoutSubsection(line).replace(/\.[^.]*[<*][^.]*$/, ".*")),
  );

/** Whether a git that reads `known` reads `key`, which Gram hasn't reviewed. */
export const readsKey = (known: ReadonlySet<string>, key: string): boolean => {
  const shape = withoutSubsection(key);
  const any = `${sectionOf(shape)}.*`;
  return known.has(shape) || (known.has(any) && !REVIEWED_TO_GIT_2_56.has(any));
};
