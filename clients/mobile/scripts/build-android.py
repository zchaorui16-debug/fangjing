"""Build the small Android client using verified portable vendor tools."""
from pathlib import Path
import os
import hashlib
import json
import secrets
import shutil
import subprocess
import zipfile
import re
from xml.sax.saxutils import escape
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]
manifest = ElementTree.parse(ROOT / 'android/AndroidManifest.xml').getroot()
android_namespace = '{http://schemas.android.com/apk/res/android}'
version = manifest.attrib[android_namespace + 'versionName']
version_code = int(manifest.attrib[android_namespace + 'versionCode'])
if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version):
    raise RuntimeError('Invalid Android release version')
TOOLS = Path(os.environ['ANDROID_SDK_ROOT'])
JAVA = Path(os.environ['JAVA_HOME']) / 'bin/java.exe'
JAVAC = JAVA.with_name('javac.exe')
KEYTOOL = JAVA.with_name('keytool.exe')
BUILD_TOOLS = Path(os.environ['ANDROID_BUILD_TOOLS_DIR']) if os.environ.get('ANDROID_BUILD_TOOLS_DIR') else TOOLS / 'build-tools' / os.environ.get('ANDROID_BUILD_TOOLS','35.0.0')
ANDROID_JAR = Path(os.environ['ANDROID_JAR']) if os.environ.get('ANDROID_JAR') else TOOLS / 'platforms' / 'android-35' / 'android.jar'
WORK = ROOT / '.runtime/android-build'
OUTPUT = ROOT / 'dist/android'
SIGNING = ROOT / '.private/android-signing'

def run(*arguments):
    # Windows Android tools interpret absolute Unicode command-line paths inconsistently.
    # Keep tool arguments project-relative, with an explicit Unicode-capable working directory.
    command = []
    for arg in arguments:
        if isinstance(arg, Path) and arg.is_relative_to(ROOT):
            command.append(arg.relative_to(ROOT).as_posix())
        elif isinstance(arg, str) and arg.startswith('file:' + str(ROOT)):
            command.append('file:' + Path(arg[5:]).relative_to(ROOT).as_posix())
        else:
            command.append(str(arg))
    result = subprocess.run(command, cwd=ROOT, capture_output=True)
    if result.returncode:
        raise RuntimeError(result.stdout.decode('utf-8', errors='replace') + result.stderr.decode('utf-8', errors='replace'))
    return (result.stdout + result.stderr).decode('utf-8', errors='replace')

for folder in [WORK, OUTPUT, SIGNING, ROOT / 'android/res/values', ROOT / 'android/res/drawable', WORK / 'classes', WORK / 'dex', WORK / 'generated']:
    folder.mkdir(parents=True, exist_ok=True)
origin = ''  # users enter their own HTTPS address on the device
(ROOT / 'android/res/values/strings.xml').write_text('<resources><string name="initial_server"></string></resources>', encoding='utf-8')
run(BUILD_TOOLS / 'aapt2.exe', 'compile', '--dir', ROOT / 'android/res', '-o', WORK / 'resources.zip')
run(BUILD_TOOLS / 'aapt2.exe', 'link', '-o', WORK / 'resources.apk', '-I', ANDROID_JAR,
    '--manifest', ROOT / 'android/AndroidManifest.xml', '--java', WORK / 'generated', WORK / 'resources.zip')
sources = list((ROOT / 'android/src').rglob('*.java')) + list((WORK / 'generated').rglob('*.java'))
bootclasspath = str(ANDROID_JAR) + os.pathsep + str(BUILD_TOOLS / 'core-lambda-stubs.jar')
run(JAVAC, '-encoding', 'UTF-8', '-source', '8', '-target', '8', '-bootclasspath', bootclasspath,
    '-d', WORK / 'classes', *sources)
run(JAVA, '-cp', BUILD_TOOLS / 'lib/d8.jar', 'com.android.tools.r8.D8', '--lib', ANDROID_JAR,
    '--min-api', '26', '--output', WORK / 'dex', *list((WORK / 'classes').rglob('*.class')))
with zipfile.ZipFile(WORK / 'unsigned.apk', 'w', compression=zipfile.ZIP_DEFLATED) as target:
    with zipfile.ZipFile(WORK / 'resources.apk') as resources:
        for item in resources.infolist():
            target.writestr(item, resources.read(item.filename))
    target.write(WORK / 'dex/classes.dex', 'classes.dex')
run(BUILD_TOOLS / 'zipalign.exe', '-f', '4', WORK / 'unsigned.apk', WORK / 'aligned.apk')
password = SIGNING / 'password.txt'
keystore = SIGNING / 'memorymap-release.p12'
if not password.exists():
    password.write_text(secrets.token_urlsafe(48), encoding='utf-8')
if not keystore.exists():
    run(KEYTOOL, '-genkeypair', '-keystore', keystore, '-storetype', 'PKCS12', '-alias', 'memorymap',
        '-storepass:file', password, '-keypass:file', password, '-keyalg', 'RSA', '-keysize', '3072',
        '-validity', '10000', '-dname', 'CN=MemoryMap Local Test,OU=Private App,O=MemoryMap,C=CN')
apk = OUTPUT / ('memorymap-v' + version + '.apk')
signer = BUILD_TOOLS / 'lib/apksigner.jar'
run(JAVA, '-jar', signer, 'sign', '--ks', keystore, '--ks-key-alias', 'memorymap', '--ks-pass', 'file:' + str(password),
    '--v1-signing-enabled', 'true', '--v2-signing-enabled', 'true',
    '--v3-signing-enabled', 'true', '--out', apk, WORK / 'aligned.apk')
verification = run(JAVA, '-jar', signer, 'verify', '--verbose', '--print-certs', apk)
badging = run(BUILD_TOOLS / 'aapt.exe', 'dump', 'badging', apk)
run(BUILD_TOOLS / 'zipalign.exe', '-c', '4', apk)
with zipfile.ZipFile(apk) as archive:
    assert archive.testzip() is None
    assert {'classes.dex', 'AndroidManifest.xml', 'resources.arsc'}.issubset(archive.namelist())
    assert not any('private' in filename or 'credential' in filename or 'keystore' in filename for filename in archive.namelist())
result = {'file': str(apk), 'bytes': apk.stat().st_size, 'sha256': hashlib.sha256(apk.read_bytes()).hexdigest(),
    'package': 'cn.memorymap.mobile', 'version': version, 'versionCode': version_code, 'minimumAndroid': '8.0', 'server': origin,
    'deviceInstallVerified': False, 'signatureVerification': verification, 'manifestVerification': badging}
(OUTPUT / 'build-verification.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({key: result[key] for key in ['file', 'bytes', 'sha256', 'minimumAndroid', 'deviceInstallVerified']}, ensure_ascii=False))
