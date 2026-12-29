// Builds the Android app without Gradle: node android/build.js
// Needs JAVA_HOME (JDK 17), ANDROID_HOME (platform 36, build-tools 36.0.0) and ZXING_JAR.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { JAVA_HOME, ANDROID_HOME, ZXING_JAR } = process.env;
if (!JAVA_HOME || !ANDROID_HOME || !ZXING_JAR) throw new Error('Set JAVA_HOME, ANDROID_HOME and ZXING_JAR first.');
const win = process.platform === 'win32';
const here = __dirname, out = process.env.OUT || path.join(here, 'build');
const tools = path.join(ANDROID_HOME, 'build-tools', '36.0.0'), sdk = path.join(ANDROID_HOME, 'platforms', 'android-36', 'android.jar');
const bin = (n) => path.join(JAVA_HOME, 'bin', win ? `${n}.exe` : n);
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const aapt2 = path.join(tools, win ? 'aapt2.exe' : 'aapt2');

fs.rmSync(out, { recursive: true, force: true });
for (const d of ['gen', 'classes', 'dex']) fs.mkdirSync(path.join(out, d), { recursive: true });
run(aapt2, ['compile', '--dir', path.join(here, 'res'), '-o', path.join(out, 'res.zip')]);
run(aapt2, ['link', '-I', sdk, '--manifest', path.join(here, 'AndroidManifest.xml'), '--java', path.join(out, 'gen'), '-o', path.join(out, 'base.apk'), path.join(out, 'res.zip')]);
run(bin('javac'), ['-nowarn', '-Xlint:-options', '-encoding', 'UTF-8', '-source', '8', '-target', '8', '-bootclasspath', [sdk, path.join(tools, 'core-lambda-stubs.jar')].join(path.delimiter), '-classpath', ZXING_JAR, '-d', path.join(out, 'classes'),
  ...[...walk(path.join(here, 'src')), ...walk(path.join(out, 'gen'))].filter((f) => f.endsWith('.java'))]);
run(bin('java'), ['-cp', path.join(tools, 'lib', 'd8.jar'), 'com.android.tools.r8.D8', '--release', '--min-api', '26', '--lib', sdk, '--output', path.join(out, 'dex'),
  ...walk(path.join(out, 'classes')).filter((f) => f.endsWith('.class')), ZXING_JAR]);
run(bin('jar'), ['uf', path.join(out, 'base.apk'), '-C', path.join(out, 'dex'), 'classes.dex']);
run(path.join(tools, win ? 'zipalign.exe' : 'zipalign'), ['-f', '-p', '4', path.join(out, 'base.apk'), path.join(out, 'aligned.apk')]);

// Android only accepts updates signed with the same key, so keep the signing folder safe.
const signing = path.join(here, 'signing'), store = path.join(signing, 'key.p12'), pass = path.join(signing, 'password.txt');
if (!fs.existsSync(store)) {
  fs.mkdirSync(signing, { recursive: true });
  fs.writeFileSync(pass, crypto.randomBytes(24).toString('base64url'), { mode: 0o600 });
  run(bin('keytool'), ['-genkeypair', '-keystore', store, '-storetype', 'PKCS12', '-storepass:file', pass, '-alias', 'app', '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10950', '-dname', 'CN=Agent Approval Widget']);
}
const { version } = require('../package.json');
const apk = path.join(out, `Agent-Approval-Phone-${version}.apk`);
run(bin('java'), ['-jar', path.join(tools, 'lib', 'apksigner.jar'), 'sign', '--ks', store, '--ks-pass', `file:${pass}`, '--out', apk, path.join(out, 'aligned.apk')]);
console.log(apk);
