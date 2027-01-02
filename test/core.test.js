'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');

var h = require('./helpers/harness');
var F = require('./helpers/fixtures');
var gumroadFake = require('./helpers/fake-gumroad');

var Core = require('../sanitizer-core');
var KEYS = gumroadFake.KEYS;

// CPU time, not wall-clock time: a busy machine must not fail the linear-time checks
function cpuMs() {
  var used = process.cpuUsage();
  return (used.user + used.system) / 1000;
}

async function proVault(core) {
  var vault = (core || Core).createVault();
  var res = await h.withFetch(gumroadFake.createFakeGumroad().fetch, function () {
    return vault.verifyGumroadLicense(KEYS.PRO);
  });
  assert.equal(res.valid, true);
  return vault;
}

/** A fetch stub that answers every Gumroad request with `responder(permalink, form)`. */
function gumroadReplying(responder) {
  var calls = [];
  var fetch = async function (url, init) {
    var form = Object.fromEntries(new URLSearchParams(init.body));
    calls.push(form);
    var body = responder(form.product_permalink, form);
    return { json: async function () { return body; } };
  };
  return { fetch: fetch, calls: calls };
}

test.describe('sanitize: built-in detectors', function () {
  var cases = [
    ['PRIVATE_KEY_BLOCK', 'PEM private key block', F.PEM],
    ['AZURE_CONN_STR', 'Azure Storage connection string', F.AZURE_STORAGE],
    ['AZURE_CONN_STR', 'Azure Service Bus connection string', F.AZURE_SERVICE_BUS],
    ['AZURE_CONN_STR', 'Azure Cosmos DB connection string', F.AZURE_COSMOS],
    ['AZURE_CONN_STR', 'Azure IoT Hub device connection string', F.AZURE_IOT],
    ['AZURE_CONN_STR', 'Azure SQL connection string', F.AZURE_SQL],
    ['DB_URI', 'Postgres URI with credentials', F.DB_URI],
    ['DB_URI', 'MongoDB SRV URI with credentials', F.MONGO_URI],
    ['OPENAI_KEY', 'OpenAI project key', F.OPENAI_KEY],
    ['OPENAI_KEY', 'Anthropic API key', F.ANTHROPIC_KEY],
    ['AWS_ACCESS_KEY', 'AWS access key id', F.AWS_ACCESS_KEY],
    ['GITHUB_TOKEN', 'GitHub classic token', F.GITHUB_PAT],
    ['GITHUB_TOKEN', 'GitHub fine-grained token', F.GITHUB_FINE_GRAINED],
    ['BEARER_JWT', 'JWT', F.JWT],
    ['EMAIL', 'email address', F.EMAIL],
    ['INTERNAL_IP', 'RFC1918 address', '192.168.10.25'],
    ['ENV_SECRET', 'Stripe restricted key', F.STRIPE_KEY],
    ['ENV_SECRET', 'Stripe webhook secret', F.STRIPE_WEBHOOK],
    ['ENV_SECRET', 'Slack token', F.SLACK_TOKEN],
    ['ENV_SECRET', 'Google API key', F.GOOGLE_API_KEY],
    ['ENV_SECRET', 'SendGrid key', F.SENDGRID_KEY],
    ['ENV_SECRET', 'npm token', F.NPM_TOKEN],
    ['ENV_SECRET', 'PyPI token', F.PYPI_TOKEN]
  ];

  cases.forEach(function (c) {
    test('redacts a ' + c[1] + ' as <' + c[0] + '_1> and restores it exactly', function () {
      var vault = Core.createVault();
      var input = 'value: ' + c[2] + ' (end)';
      var res = vault.sanitize(input);
      assert.equal(res.sanitizedText, 'value: <' + c[0] + '_1> (end)');
      assert.equal(res.changed, true);
      assert.equal(res.totalRedactions, 1);
      assert.deepEqual(res.countsByCategory, Object.fromEntries([[c[0], 1]]));
      assert.deepEqual(res.placeholdersUsed, ['<' + c[0] + '_1>']);
      assert.equal(vault.restore(res.sanitizedText).restoredText, input);
    });
  });

  test('keeps the "Bearer " prefix and redacts only the token', function () {
    var res = Core.createVault().sanitize('Authorization: Bearer ' + F.BEARER);
    assert.equal(res.sanitizedText, 'Authorization: Bearer <BEARER_JWT_1>');
  });

  test('redacts the password of a URL whatever the scheme, host shape and email setting (#19)', function () {
    var pw = 'EXAMPLEpw' + '77';
    [true, false].forEach(function (emails) {
      var vault = Core.createVault();
      var input = [
        'REDIS_URL=redis://:' + pw + '@redis:6379/0',
        'rediss://:' + pw + '@10.0.0.5',
        'git clone https://alice:' + pw + '@git.example.com/acme/app.git',
        'proxy: http://bob:' + pw + '@proxy.corp:3128',
        'ftp://u:' + pw + '@localhost/x'
      ].join('\n');
      var res = vault.sanitize(input, { redactEmails: emails, redactInternalIps: false });
      assert.equal(res.sanitizedText, [
        'REDIS_URL=<DB_URI_1>',
        '<DB_URI_2>',
        'git clone https://alice:<URL_PASSWORD_1>@git.example.com/acme/app.git',
        'proxy: http://bob:<URL_PASSWORD_1>@proxy.corp:3128',
        'ftp://u:<URL_PASSWORD_1>@localhost/x'
      ].join('\n'));
      assert.equal(vault.restore(res.sanitizedText).restoredText, input);
      assert.equal(vault.entries().find(function (e) { return e.category === 'URL_PASSWORD'; }).severity, 'CRITICAL');
    });
  });

  test('leaves URL and curl credentials that are variable references, and URLs without a password', function () {
    var input = 'https://u:${TOKEN}@h.example https://u:$PASS@h.example https://u:{{pw}}@h.example https://u:%PW%@h.example https://h.example:8443/a@b ssh://git@h.example\ncurl -u "$U:$P" https://h.example';
    var res = Core.createVault().sanitize(input, { redactEmails: false });
    assert.equal(res.sanitizedText, input);
  });

  test('redacts HTTP Basic credentials and curl -u passwords, keeping the user name (#20, #54)', function () {
    var b64 = Buffer.from('alice:' + 'EXAMPLEpw').toString('base64');
    var vault = Core.createVault();
    var input = [
      'Authorization: Basic ' + b64,
      "curl -H 'Proxy-Authorization: Basic " + b64 + "' https://api.example.com",
      'curl -u alice:EXAMPLEpw' + '123 https://api.example.com',
      'curl -s \\\n  --user "bob:EXAMPLEpw' + '456" https://api.example.com',
      'curl --user=carol:EXAMPLEpw' + '789 x',
      'curl -u alice https://api.example.com',
      'Basic authentication, Basic abcdefghi and Basic ' + Buffer.from('a\u0001:b').toString('base64') + ' stay',
      'docker run -u 1000:1000 img',
      'git -c http.extraheader="AUTHORIZATION: basic ' + b64 + '" fetch',
      'authorization: BASIC ' + b64,
      'basic ' + b64 + ' and Authorization: basic abcdefghi stay'
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      'Authorization: Basic <HTTP_AUTH_1>',
      "curl -H 'Proxy-Authorization: Basic <HTTP_AUTH_1>' https://api.example.com",
      'curl -u alice:<HTTP_AUTH_2> https://api.example.com',
      'curl -s \\\n  --user "bob:<HTTP_AUTH_3>" https://api.example.com',
      'curl --user=carol:<HTTP_AUTH_4> x',
      'curl -u alice https://api.example.com',
      'Basic authentication, Basic abcdefghi and Basic ' + Buffer.from('a\u0001:b').toString('base64') + ' stay',
      'docker run -u 1000:1000 img',
      'git -c http.extraheader="AUTHORIZATION: basic <HTTP_AUTH_1>" fetch',
      'authorization: BASIC <HTTP_AUTH_1>',
      'basic ' + b64 + ' and Authorization: basic abcdefghi stay'
    ].join('\n'));
    assert.equal(res.countsByCategory.HTTP_AUTH, 7);
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
    assert.equal(vault.entries()[0].severity, 'CRITICAL');
  });

  test('redacts Authorization credentials under any other scheme, keeping the scheme (#49)', function () {
    var hex = '0123456789abcdef' + '0123456789abcdef01234567';
    var vault = Core.createVault();
    var input = [
      'curl -H "Authorization: token ' + hex + '" https://api.github.com/user',
      'authorization: bearer abcdEFGH1234' + 'ijklMNOP5678',
      'Proxy-Authorization: SSWS 00QCjAl4MlV-' + 'WPXM-Zq8rT2vB9xKmN4pW',
      'Authorization: key=AAAAx1y2z3w:' + 'APA91bHPRgkF3JUikC4ENAHE',
      'Authorization: Discogs token=AbCdEf123456' + 'GhIjKl789',
      "$h = ['Authorization' => 'Token " + hex + "'];",
      'req.Header.Set("Authorization", "token ' + hex + '")',
      "headers['Authorization'] = 'token " + hex + "'"
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      'curl -H "Authorization: token <HTTP_AUTH_1>" https://api.github.com/user',
      'authorization: bearer <HTTP_AUTH_2>',
      'Proxy-Authorization: SSWS <HTTP_AUTH_3>',
      'Authorization: key=<HTTP_AUTH_4>',
      'Authorization: Discogs token=<HTTP_AUTH_5>',
      "$h = ['Authorization' => 'Token <HTTP_AUTH_1>'];",
      'req.Header.Set("Authorization", "token <HTTP_AUTH_1>")',
      "headers['Authorization'] = 'token <HTTP_AUTH_1>'"
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
  });

  test('leaves Authorization values that are references, placeholders, code or prose (#49)', function () {
    var input = [
      'Authorization: token $GITHUB_TOKEN',
      'Authorization: token ${{ secrets.GITHUB_TOKEN }}',
      'Authorization: token {{token}} and token <your-token>',
      'Authorization: token YOUR_GITHUB_TOKEN_HERE',
      'headers = {"Authorization": "token " + tok}',
      'Authorization: Bot config.discordToken12345',
      'Authorization: see https://docs.example.com/v2/auth',
      'Authorization, required for api/v2/items/1234',
      'Authorization: Bearer <BEARER_JWT_1>'
    ].join('\n');
    assert.equal(Core.createVault().sanitize(input).sanitizedText, input);
  });

  test('redacts secrets given as a separate argument: set -gx, setenv, setx, aws configure set, Setenv, secret stores (#51)', function () {
    var key = 'AbCd1234EfGh' + '5678IjKl';
    var vault = Core.createVault();
    var input = [
      'set -gx OPENAI_API_KEY ' + key,
      'setenv AWS_SECRET_ACCESS_KEY wJalrXUtnFEMI/K7MDENG/' + 'bPxRfiCYEXAMPLEKEY',
      'setx GITHUB_TOKEN "' + key + 'x" /M',
      'aws configure set default.aws_secret_access_key Pa55w0rd' + 'Xyz',
      'System.setProperty("db.password", "hunter' + 'two");',
      'os.Setenv("GITHUB_TOKEN", "' + key + 'x")',
      'set password "hunter"',
      'gh secret set API_KEY --env prod --body ' + key,
      'az keyvault secret set --vault-name v --name db --value Pa55w0rd' + 'Xyz'
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      'set -gx OPENAI_API_KEY <ENV_SECRET_1>',
      'setenv AWS_SECRET_ACCESS_KEY <ENV_SECRET_2>',
      'setx GITHUB_TOKEN "<ENV_SECRET_3>" /M',
      'aws configure set default.aws_secret_access_key <ENV_SECRET_4>',
      'System.setProperty("db.password", "<ENV_SECRET_6>");',
      'os.Setenv("GITHUB_TOKEN", "<ENV_SECRET_3>")',
      'set password "<ENV_SECRET_5>"',
      'gh secret set API_KEY --env prod --body <CLI_PASSWORD_1>',
      'az keyvault secret set --vault-name v --name db --value <CLI_PASSWORD_2>'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
  });

  test('leaves separate-argument settings that are not secrets, references, flags or prose (#51)', function () {
    var input = [
      'set -x PATH /usr/bin $PATH',
      'setenv EDITOR vim',
      'aws configure set region us-east-1',
      'gh secret set API_KEY --body "$VAR"',
      'setx API_KEY %KEY%',
      'set API_KEY before running',
      'set -x PWD /tmp',
      'set tokens 100000000',
      'System.setProperty("user.home", "/tmp/x")'
    ].join('\n');
    assert.equal(Core.createVault().sanitize(input).sanitizedText, input);
  });

  test('redacts values handed to secret stores: flags, NAME=VALUE pairs, here-strings and echo pipes (#53)', function () {
    var key = 'AbCd1234EfGh' + '5678IjKl';
    var vault = Core.createVault();
    var input = [
      'aws secretsmanager create-secret --name db --secret-string ' + key,
      'aws ssm put-parameter --name /db/pw --type SecureString --value Pa55w0rd' + 'Xyz',
      'security add-generic-password -a me -s svc -w "' + key + '"',
      'dotnet user-secrets set "Stripe:Key" sk' + 'Abc12345xyz',
      'eas secret:create --scope project --name API --value ' + key,
      'fly secrets set DATABASE_URL=pgpass' + 'word9 PORT=8080 A=$B',
      'vault kv put -mount=secret app value=Pa55w0rd' + 'Xyz cert=@cert.pem',
      'gh secret set NPM_TOKEN <<< "' + key + 'x"',
      'echo -n ' + key + 'y | npx vercel env add API production',
      "printf '%s' Pa55w0rd" + "Qrs | wrangler secret put API_KEY"
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      'aws secretsmanager create-secret --name db --secret-string <CLI_PASSWORD_1>',
      'aws ssm put-parameter --name /db/pw --type SecureString --value <CLI_PASSWORD_2>',
      'security add-generic-password -a me -s svc -w "<CLI_PASSWORD_1>"',
      'dotnet user-secrets set "Stripe:Key" <CLI_PASSWORD_3>',
      'eas secret:create --scope project --name API --value <CLI_PASSWORD_1>',
      'fly secrets set DATABASE_URL=<ENV_SECRET_1> PORT=8080 A=$B',
      'vault kv put -mount=secret app value=<ENV_SECRET_2> cert=@cert.pem',
      'gh secret set NPM_TOKEN <<< "<CLI_PASSWORD_4>"',
      'echo -n <CLI_PASSWORD_5> | npx vercel env add API production',
      "printf '%s' <CLI_PASSWORD_6> | wrangler secret put API_KEY"
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
  });

  test('leaves secret-store commands without a literal value, file inputs and unrelated pipes (#53)', function () {
    var input = [
      'echo hello world | gh secret set X',
      'echo $TOKEN | gh secret set X',
      'gh secret set X <<< "$TOKEN"',
      'aws secretsmanager create-secret --name db --secret-string file://s.json',
      'aws ssm put-parameter --name n --type String --value plainvalue',
      'security add-generic-password -a me -s svc -w',
      'eas secret:create --scope project --name API',
      'echo something | grep some'
    ].join('\n');
    assert.equal(Core.createVault().sanitize(input).sanitizedText, input);
  });

  test('redacts tool-specific password options: zip, 7z, rar, ldap*, sqlcmd, mosquitto, keytool, gpg, htpasswd, stdin (#55)', function () {
    var k = 'Pa55w0rd' + 'Xyz';
    var vault = Core.createVault();
    var input = [
      'zip -r -P ' + k + ' out.zip dir',
      'unzip -P "' + k + '" a.zip',
      '7z a -p' + k + ' -mhe=on out.7z dir',
      'rar a -hp' + k + ' a.rar f',
      'ldapsearch -x -D cn=admin,dc=x -w ' + k + ' -b dc=x',
      'sqlcmd -S srv -U sa -P' + k + 'Q -Q "select 1"',
      'mosquitto_pub -h h -u me -P ' + k + 'R -t t -m m',
      'keytool -genkeypair -keystore ks.jks -storepass ' + k + 'S -keypass ' + k + 'T',
      'gpg --batch --passphrase ' + k + 'U -c f',
      'htpasswd -bc .htpasswd admin ' + k + 'V',
      'htpasswd -nbB admin ' + k + 'W',
      'echo ' + k + 'X | sudo -S apt update',
      'echo "' + k + 'Y" | docker login -u me --password-stdin ghcr.io'
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      'zip -r -P <CLI_PASSWORD_1> out.zip dir',
      'unzip -P "<CLI_PASSWORD_1>" a.zip',
      '7z a -p<CLI_PASSWORD_1> -mhe=on out.7z dir',
      'rar a -hp<CLI_PASSWORD_1> a.rar f',
      'ldapsearch -x -D cn=admin,dc=x -w <CLI_PASSWORD_1> -b dc=x',
      'sqlcmd -S srv -U sa -P<CLI_PASSWORD_2> -Q "select 1"',
      'mosquitto_pub -h h -u me -P <CLI_PASSWORD_3> -t t -m m',
      'keytool -genkeypair -keystore ks.jks -storepass <CLI_PASSWORD_4> -keypass <CLI_PASSWORD_5>',
      'gpg --batch --passphrase <CLI_PASSWORD_8> -c f',
      'htpasswd -bc .htpasswd admin <CLI_PASSWORD_7>',
      'htpasswd -nbB admin <CLI_PASSWORD_6>',
      'echo <CLI_PASSWORD_9> | sudo -S apt update',
      'echo "<CLI_PASSWORD_10>" | docker login -u me --password-stdin ghcr.io'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
  });

  test('leaves password prompts, env and file references and unrelated -P/-p/-w options alone (#55)', function () {
    var input = [
      'zip -r out.zip dir && grep -P "\\d+" log',
      '7z a -p out.7z dir',
      'rar a -p- a.rar f',
      'ldapsearch -x -W -b dc=x',
      'sqlcmd -S srv -E',
      'keytool -list -keystore ks.jks -storepass:env KS_PASS',
      'keytool -list -storepass $KS_PASS',
      'gpg --passphrase-fd 0 -c f',
      'htpasswd -c .htpasswd admin',
      'echo $PW | sudo -S apt update',
      'echo hello | sudo tee /etc/x',
      'cat pw.txt | docker login -u me --password-stdin'
    ].join('\n');
    assert.equal(Core.createVault().sanitize(input).sanitizedText, input);
    ['7z '.repeat(100000), 'zip '.repeat(75000) + ' -P', 'ldapsearch '.repeat(27000) + ' -w'].forEach(function (text) {
      var started = cpuMs();
      Core.createVault().sanitize(text);
      assert.ok(cpuMs() - started < 2000, 'took ' + Math.round(cpuMs() - started) + ' ms');
    });
  });

  test('redacts Windows net use and net user passwords, leaving prompts, options and prose (#56)', function () {
    var k = 'Pa55w0rd' + 'Xyz';
    var vault = Core.createVault();
    var input = [
      'net use Z: \\\\srv\\share ' + k + ' /user:DOM\\me /persistent:yes',
      'net use \\\\srv\\ipc$ /user:DOM\\me ' + k + 'A',
      'NET USE * "\\\\srv\\my share" "' + k + 'B" /USER:me',
      'net user backup ' + k + 'C /add',
      'net user "Backup User" ' + k + 'D /add /y'
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      'net use Z: \\\\srv\\share <CLI_PASSWORD_1> /user:DOM\\me /persistent:yes',
      'net use \\\\srv\\ipc$ /user:DOM\\me <CLI_PASSWORD_2>',
      'NET USE * "\\\\srv\\my share" "<CLI_PASSWORD_3>" /USER:me',
      'net user backup <CLI_PASSWORD_4> /add',
      'net user "Backup User" <CLI_PASSWORD_5> /add /y'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
    var keep = [
      'net use Z: \\\\srv\\share /persistent:yes',
      'net use * \\\\srv\\share /user:me *',
      'net use Z: /delete',
      'net user me /domain',
      'net user me *',
      'net user accounts are managed centrally'
    ].join('\n');
    assert.equal(Core.createVault().sanitize(keep).sanitizedText, keep);
  });

  test('redacts the password an expect script sends after a password prompt, never the text between (#57)', function () {
    var k = 'Tr0ub4dor' + '3x';
    var vault = Core.createVault();
    var input = [
      "expect -c 'spawn ssh admin@host; expect \"password:\"; send \"" + k + "\\r\"; interact'",
      'expect "*assword*"',
      'send -- "' + k + 'A\\r"',
      'expect {',
      '  "Enter passphrase" { send "' + k + 'B\\r"; exp_continue }',
      '}',
      'expect {PASSWORD:} ; exp_send {' + k + '\\$C\\n}'
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      "expect -c 'spawn ssh admin@host; expect \"password:\"; send \"<CLI_PASSWORD_1>\\r\"; interact'",
      'expect "*assword*"',
      'send -- "<CLI_PASSWORD_2>\\r"',
      'expect {',
      '  "Enter passphrase" { send "<CLI_PASSWORD_3>\\r"; exp_continue }',
      '}',
      'expect {PASSWORD:} ; exp_send {<CLI_PASSWORD_4>\\n}'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
    var keep = [
      'expect "password:"; send "$password\\r"',
      'expect "password:"; send "\\r"',
      'expect "login:"; send "admin\\r"',
      '"yes/no" { send "yes\\r" }',
      'send "lonely\\r"',
      'expect "password:" ; send_user "done\\n"'
    ].join('\n');
    assert.equal(Core.createVault().sanitize(keep).sanitizedText, keep);
    ['"password '.repeat(60000) + ' send', '"password" ;'.repeat(40000) + ' send'].forEach(function (text) {
      var started = cpuMs();
      Core.createVault().sanitize(text);
      assert.ok(cpuMs() - started < 2000, 'took ' + Math.round(cpuMs() - started) + ' ms');
    });
  });

  test('redacts the password field of .pgpass lines, leaving other colon-separated lines (#58)', function () {
    var k = 'Xk9vQ2mP' + 'z7Lw';
    var vault = Core.createVault();
    var input = [
      'db.example.com:5432:appdb:appuser:' + k,
      '*:*:*:postgres:' + k + 'A',
      'pg\\:host:5432:*:replicator:a\\:b\\\\' + k + '   '
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      'db.example.com:5432:appdb:appuser:<CLI_PASSWORD_1>',
      '*:*:*:postgres:<CLI_PASSWORD_2>',
      'pg\\:host:5432:*:replicator:<CLI_PASSWORD_3>   '
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
    var keep = ['#db:5432:x:y:commented', 'db:5432:x:y', 'db:5432:x:y:z:w', 'db:port:x:y:z', '12:30:45:00:01',
      'localhost:5432:*:me:$PGPW'].join('\n');
    assert.equal(Core.createVault().sanitize(keep).sanitizedText, keep);
  });

  test('redacts a secret key that follows a comma, as in mount and fstab option lists (#59)', function () {
    var k = 'CifsPass' + 'w0rd';
    var vault = Core.createVault();
    var input = [
      'mount -t cifs //srv/s /mnt -o username=bob,password=' + k + ',uid=1000',
      '//srv/s /mnt cifs username=bob,password=' + k + 'A,vers=3.0 0 0',
      'sshfs bob@host:/ /mnt -o reconnect,passwd=' + k + 'B'
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      'mount -t cifs //srv/s /mnt -o username=bob,password=<ENV_SECRET_1>,uid=1000',
      '//srv/s /mnt cifs username=bob,password=<ENV_SECRET_2>,vers=3.0 0 0',
      'sshfs bob@host:/ /mnt -o reconnect,passwd=<ENV_SECRET_3>'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
    var keep = ['f(a,password=password)', 'f(a, password=password)', 'f(a,pwd=get_pwd())', 'login(user,password=self.pw)',
      'cols: id,password_hash,created_at'].join('\n');
    assert.equal(Core.createVault().sanitize(keep).sanitizedText, keep);
    var started = cpuMs();
    Core.createVault().sanitize('password=' + ')'.repeat(300000) + 'x');
    assert.ok(cpuMs() - started < 2000, 'took ' + Math.round(cpuMs() - started) + ' ms');
  });

  test('redacts openssl -k/-K, ssh-keygen -P/-N and rclone config secret pairs, every one in a command (#60)', function () {
    var k = 'EncKeyPa' + 'ss42';
    var vault = Core.createVault();
    var input = [
      'openssl enc -aes-256-cbc -salt -in db.sql -out db.enc -k ' + k,
      'openssl enc -d -aes-128-cbc -K "' + k + 'A" -iv 0102 -in x',
      'ssh-keygen -p -P ' + k + 'B -N ' + k + 'C -f ~/.ssh/id_rsa',
      'rclone config create s3r s3 access_key_id AKIAEXAMPLE secret_access_key ' + k + 'D',
      'rclone config create ftp1 ftp host ftp.x.com user bob pass ' + k + 'E --obscure',
      'rclone config update b2r key=' + k + 'F'
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      'openssl enc -aes-256-cbc -salt -in db.sql -out db.enc -k <CLI_PASSWORD_1>',
      'openssl enc -d -aes-128-cbc -K "<CLI_PASSWORD_2>" -iv 0102 -in x',
      'ssh-keygen -p -P <CLI_PASSWORD_3> -N <CLI_PASSWORD_4> -f ~/.ssh/id_rsa',
      'rclone config create s3r s3 access_key_id AKIAEXAMPLE secret_access_key <CLI_PASSWORD_5>',
      'rclone config create ftp1 ftp host ftp.x.com user bob pass <CLI_PASSWORD_6> --obscure',
      'rclone config update b2r key=<CLI_PASSWORD_7>'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
    var keep = ['ssh-keygen -t rsa -N "" -f k', "ssh-keygen -N '' -f k", 'openssl enc -k $PW -in f',
      'openssl enc -kfile pw.txt -in f', 'tar -N 2024-01-01 -c .', 'curl -k https://x', 'rclone config create pass ftp host h',
      "rclone config create gd drive token '{}'"].join('\n');
    assert.equal(Core.createVault().sanitize(keep).sanitizedText, keep);
    ['openssl '.repeat(80000), 'ssh-keygen '.repeat(60000) + ' -N', 'rclone config create '.repeat(30000)].forEach(function (text) {
      var started = cpuMs();
      Core.createVault().sanitize(text);
      assert.ok(cpuMs() - started < 2000, 'took ' + Math.round(cpuMs() - started) + ' ms');
    });
  });

  test('a long line of older CLI command words stays linear, and a command word as an argument still works (#61)', function () {
    ['mysql', 'docker login', 'mongo', 'redis-cli', 'smbclient', 'curl', 'gh secret set', 'az keyvault secret set',
      'eas secret:create'].forEach(function (word) {
      var text = (word + ' ').repeat(Math.floor(300000 / (word.length + 1)));
      var started = cpuMs();
      Core.createVault().sanitize(text);
      assert.ok(cpuMs() - started < 2000, word + ' took ' + Math.round(cpuMs() - started) + ' ms');
    });
    var k = 'S3cret' + 'Xyz';
    assert.equal(Core.createVault().sanitize('mysql -u root mysql -p' + k + '\ncurl https://curl.se -u me:' + k).sanitizedText,
      'mysql -u root mysql -p<CLI_PASSWORD_1>\ncurl https://curl.se -u me:<HTTP_AUTH_1>');
  });

  test('redacts package-registry credentials in .npmrc, .yarnrc.yml and Composer auth.json (#50)', function () {
    var hex = '0123456789abcdef' + '0123456789abcdef01234567';
    var vault = Core.createVault();
    var input = [
      '//npm.pkg.github.com/:_authToken=' + hex,
      '//pkgs.dev.azure.com/org/_packaging/feed/npm/registry/:_password=YWJjZGVmZ2hp' + 'amtsbW5vcHFyc3R1dnd4eXoxMjM0NTY=',
      '//registry.example.com/:_auth = dXNlcjpQYTU1' + 'dzByZFh5eg==',
      'npmAuthIdent: "deploy:Pa55w0rd' + 'Xyz"',
      'npmAuthIdent: ZGVwbG95OlBh' + 'NTV3MHJkWHl6',
      '"github-oauth": {"github.com": "' + hex + '"}',
      '"gitlab-token": {\n    "gitlab.example.com": "AbCd1234' + 'EfGh5678"\n}'
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      '//npm.pkg.github.com/:_authToken=<ENV_SECRET_1>',
      '//pkgs.dev.azure.com/org/_packaging/feed/npm/registry/:_password=<ENV_SECRET_2>',
      '//registry.example.com/:_auth = <ENV_SECRET_3>',
      'npmAuthIdent: "deploy:<ENV_SECRET_4>"',
      'npmAuthIdent: <ENV_SECRET_5>',
      '"github-oauth": {"github.com": "<ENV_SECRET_1>"}',
      '"gitlab-token": {\n    "gitlab.example.com": "<ENV_SECRET_6>"\n}'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
  });

  test('leaves registry settings that are references, placeholders or not credentials (#50)', function () {
    var input = [
      '//registry.npmjs.org/:_authToken=${NPM_TOKEN}',
      '//registry.npmjs.org/:always-auth=true',
      '//registry.example.com/:username=deploy',
      'npmAuthIdent: "${NPM_USER}:${NPM_PASS}"',
      '"bearer": {"api.example.com": "<your-token>"}',
      '    _auth = HTTPBasicAuth(user, pw)'
    ].join('\n');
    assert.equal(Core.createVault().sanitize(input).sanitizedText, input);
  });

  test('a second sanitize pass leaves curl -u placeholders alone, so restore returns the password (#35)', function () {
    var vault = Core.createVault();
    var input = 'curl -u alice:EXAMPLEpw' + '123 https://api.example.com\ncurl --user="bob:EXAMPLEpw' + '456" x';
    var once = vault.sanitize(input).sanitizedText;
    var twice = vault.sanitize(once);
    assert.equal(twice.sanitizedText, once);
    assert.equal(twice.totalRedactions, 0);
    assert.equal(vault.restore(twice.sanitizedText).restoredText, input);
  });

  test('redacts passwords given to command-line flags and in .netrc, keeping the command readable (#28)', function () {
    var vault = Core.createVault();
    var input = [
      'mysql -u root -pEXAMPLEpw01 -h db app',
      'mysqldump -uroot -p"EXAMPLEpw02" app | gzip > app.sql.gz',
      'docker login -u ci -p EXAMPLEpw03 registry.example.com',
      'podman login --username ci \\\n  --password=EXAMPLEpw04 quay.io',
      'helm registry login ghcr.io -u ci --password EXAMPLEpw05',
      "sshpass -p 'EXAMPLEpw06!' ssh deploy@db.example",
      'sshpass -e -pEXAMPLEpw07 scp a b',
      'mongosh -u admin -p EXAMPLEpw08 --host db',
      'redis-cli -h cache -a EXAMPLEpw09 ping',
      'smbclient //fs/share -U alice%EXAMPLEpw10',
      'machine api.example.com login bob password EXAMPLEpw11',
      'machine git.example.com\n  login bob\n  password EXAMPLEpw12'
    ].join('\n');
    var res = vault.sanitize(input, { entropyDetection: false, redactEmails: false });
    assert.equal(res.sanitizedText, [
      'mysql -u root -p<CLI_PASSWORD_1> -h db app',
      'mysqldump -uroot -p"<CLI_PASSWORD_2>" app | gzip > app.sql.gz',
      'docker login -u ci -p <CLI_PASSWORD_3> registry.example.com',
      'podman login --username ci \\\n  --password=<CLI_PASSWORD_4> quay.io',
      'helm registry login ghcr.io -u ci --password <CLI_PASSWORD_5>',
      "sshpass -p '<CLI_PASSWORD_8>' ssh deploy@db.example",
      'sshpass -e -p<CLI_PASSWORD_9> scp a b',
      'mongosh -u admin -p <CLI_PASSWORD_6> --host db',
      'redis-cli -h cache -a <CLI_PASSWORD_7> ping',
      'smbclient //fs/share -U alice%<CLI_PASSWORD_10>',
      'machine api.example.com login bob password <CLI_PASSWORD_11>',
      'machine git.example.com\n  login bob\n  password <CLI_PASSWORD_12>'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
    assert.equal(vault.entries()[0].severity, 'CRITICAL');
    assert.equal(vault.sanitize(res.sanitizedText, { entropyDetection: false, redactEmails: false }).sanitizedText, res.sanitizedText);
  });

  test('redacts a password given as the first option after the command (#28)', function () {
    var vault = Core.createVault();
    var input = [
      'mysql -pEXAMPLEpw21 app',
      'mysqldump -p"EXAMPLEpw22" app',
      'mongosh -p EXAMPLEpw23',
      'redis-cli -a EXAMPLEpw24 ping',
      'smbclient -U alice%EXAMPLEpw25 //fs/share'
    ].join('\n');
    var res = vault.sanitize(input, { entropyDetection: false });
    assert.equal(res.sanitizedText, [
      'mysql -p<CLI_PASSWORD_1> app',
      'mysqldump -p"<CLI_PASSWORD_2>" app',
      'mongosh -p <CLI_PASSWORD_3>',
      'redis-cli -a <CLI_PASSWORD_4> ping',
      'smbclient -U alice%<CLI_PASSWORD_5> //fs/share'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
    assert.equal(Core.createVault().sanitize('mysql -p app\nmongosh -p --quiet').sanitizedText, 'mysql -p app\nmongosh -p --quiet');
  });

  test('leaves password prompts, stdin, variables, ports and database names after -p alone (#28)', function () {
    var input = [
      'mysql -u root -p app',
      'echo "$PW" | docker login -u ci --password-stdin ghcr.io',
      'docker login -u ci -p $DOCKER_PASSWORD ghcr.io',
      'docker run --name mysql -p3306:3306 -p 8080:80 mysql:8',
      'mongosh -u admin -p --authenticationDatabase admin',
      'sshpass -f pw.txt ssh -p 2222 host',
      'ssh -p 2222 host; mysql -h db app'
    ].join('\n');
    assert.equal(Core.createVault().sanitize(input).sanitizedText, input);
  });

  test('redacts secret long flags of any command, az login -p and kubectl --from-literal (#48)', function () {
    var vault = Core.createVault();
    var input = [
      'az login --service-principal -u app -p EXAMPLEpw31 --tenant t',
      'mycli deploy --api-key EXAMPLEpw32 --region eu',
      'vault login --token "EXAMPLEpw33"',
      'kubectl create secret generic db --from-literal=password=EXAMPLEpw34'
    ].join('\n');
    var res = vault.sanitize(input, { entropyDetection: false });
    assert.equal(res.sanitizedText, [
      'az login --service-principal -u app -p <CLI_PASSWORD_1> --tenant t',
      'mycli deploy --api-key <CLI_PASSWORD_2> --region eu',
      'vault login --token "<CLI_PASSWORD_3>"',
      'kubectl create secret generic db --from-literal=password=<ENV_SECRET_1>'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
    var keep = [
      'az login --password $AZ_PW', 'x --password --tenant t', 'x --password-file pw.txt --password-stdin',
      'docker build --secret id=npmrc,src=.npmrc .', 'gh auth login --with-token < tok.txt',
      'mycli --api-key <your-key>', 'mycli --token {{ secrets.T }}'
    ].join('\n');
    assert.equal(Core.createVault().sanitize(keep).sanitizedText, keep);
  });

  test('redacts the secret part of Slack, Discord, Teams and Google Chat webhook URLs (#27)', function () {

    var vault = Core.createVault();
    var input = [
      'SLACK_WEBHOOK=https://hooks.slack.com/services/T0AAAAAAA/B0BBBBBBB/' + 'EXAMPLEwebhook0000000000',
      'wf: https://hooks.slack.com/workflows/T0AAAAAAA/A0CCCCCCC/123456/' + 'EXAMPLEwebhook0000000000.',
      'discord: https://discord.com/api/webhooks/123456789012345678/EXAMPLE_discord-webhook-token-0000000000000000000000000000000000000',
      'old = "https://canary.discordapp.com/api/v10/webhooks/123456789012345678/EXAMPLEdiscordToken000000"',
      'teams: https://contoso.webhook.office.com/webhookb2/11111111-2222-3333-4444-555555555555@66666666-7777-8888-9999-000000000000/IncomingWebhook/0123456789abcdef0123456789abcdef/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      'gchat=https://chat.googleapis.com/v1/spaces/AAAAbcdEfg0/messages?key=EXAMPLEkey000&token=EXAMPLEtoken000%3D',
      'Docs: https://api.slack.com/messaging/webhooks, https://hooks.slack.com/services/ and https://discord.com/api/webhooks/123456789012345678/short'
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      'SLACK_WEBHOOK=https://hooks.slack.com/services/<WEBHOOK_URL_1>',
      'wf: https://hooks.slack.com/workflows/<WEBHOOK_URL_2>.',
      'discord: https://discord.com/api/webhooks/123456789012345678/<WEBHOOK_URL_3>',
      'old = "https://canary.discordapp.com/api/v10/webhooks/123456789012345678/<WEBHOOK_URL_4>"',
      'teams: https://contoso.webhook.office.com/webhookb2/<WEBHOOK_URL_5>',
      'gchat=https://chat.googleapis.com/v1/spaces/AAAAbcdEfg0/messages?<WEBHOOK_URL_6>',
      'Docs: https://api.slack.com/messaging/webhooks, https://hooks.slack.com/services/ and https://discord.com/api/webhooks/123456789012345678/short'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
    assert.equal(vault.entries()[0].severity, 'CRITICAL');
  });

  test('redacts private, CGNAT and Tailscale IPv4s but not public ones or longer dotted numbers', function () {
    var vault = Core.createVault();
    var res = vault.sanitize('a 10.1.2.3 b 172.20.0.5 c 100.64.0.1 d 8.8.8.8 e 172.32.0.1 f 1.10.2.3.4');
    assert.equal(res.sanitizedText, 'a <INTERNAL_IP_1> b <INTERNAL_IP_2> c <INTERNAL_IP_3> d 8.8.8.8 e 172.32.0.1 f 1.10.2.3.4');
  });

  test('redacts quoted and unquoted secret assignments in .env, YAML and JSON', function () {
    var vault = Core.createVault();
    var input = [
      '"client_secret": "s3cr3tValue99",',
      "API_KEY='k3y-material-77'",
      'DB_PASSWORD=hunter2hunter2',
      'auth_token: tok3nValue88'
    ].join('\n');
    var res = vault.sanitize(input);
    assert.equal(res.sanitizedText, [
      '"client_secret": "<ENV_SECRET_1>",',
      "API_KEY='<ENV_SECRET_2>'",
      'DB_PASSWORD=<ENV_SECRET_3>',
      'auth_token: <ENV_SECRET_4>'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
  });

  test('redacts any *_TOKEN and *_PASS assignment, quoted or not (#5)', function () {
    var vault = Core.createVault();
    var input = [
      'DISCORD_TOKEN=MTE4OTk3NzQ1NjEyMzQ1Njc4OQ.GhIjKl.abcdefghijklmnop',
      'SLACK_TOKEN=abcd1234efgh5678ijkl',
      'HF_TOKEN="hf_aBcDeFgHiJkLmNoPqRsTuVwXyZ012345"',
      "VERCEL_TOKEN = 'Ab12Cd34Ef56Gh78Ij90Kl12'",
      'GITHUB_TOKEN=v1.0123456789abcdef0123456789abcdef01234567',
      '  token: 7f9c2ba4e88f827d616045507605853e',
      '"githubToken": "abcdef123456"',
      'DB_PASS=hunter2hunter2',
      'pass: "s3cr3t-pass"'
    ].join('\n');
    var res = vault.sanitize(input, { redactEmails: false });
    assert.equal(res.sanitizedText, [
      'DISCORD_TOKEN=<ENV_SECRET_5>',
      'SLACK_TOKEN=<ENV_SECRET_6>',
      'HF_TOKEN="<ENV_SECRET_1>"',
      "VERCEL_TOKEN = '<ENV_SECRET_2>'",
      'GITHUB_TOKEN=<ENV_SECRET_7>',
      '  token: <ENV_SECRET_8>',
      '"githubToken": "<ENV_SECRET_3>"',
      'DB_PASS=<ENV_SECRET_9>',
      'pass: "<ENV_SECRET_4>"'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
  });

  test('leaves keys that only contain TOKEN or PASS inside a longer word alone (#5)', function () {
    var input = [
      'TOKEN=$TOKEN',
      'TOKEN=changeme',
      'max_tokens: 1000000',
      'tokenizer: gpt2-tokenizer',
      'TOKEN_TYPE=Bearer-token',
      'BYPASS_MODE=enabled',
      'PASSPORT=strategy-local',
      'compass: northwest'
    ].join('\n');
    var res = Core.createVault().sanitize(input, { redactEmails: false });
    assert.equal(res.sanitizedText, input);
    assert.equal(res.totalRedactions, 0);
  });

  test('redacts secrets after ";", inside a quoted header and in URL query parameters (#10)', function () {
    var vault = Core.createVault();
    var input = [
      'Server=db.internal;Database=app;User Id=sa;Password=TestOnlyPw99x;',
      'curl -H "X-API-Key: TestOnlyKey12345abc" https://api.example.com',
      "curl -H 'Auth-Token: TestOnlyTok12345abc'",
      'GET https://api.example.com/v1/items?api_key=TestOnlyQuery12345&q=1',
      'https://acct.blob.core.windows.net/c/f?sv=2022-11-02&sig=TestOnlySig12345%3D&se=1'
    ].join('\n');
    var res = vault.sanitize(input, { redactEmails: false });
    assert.equal(res.sanitizedText, [
      'Server=db.internal;Database=app;User Id=sa;Password=<ENV_SECRET_1>;',
      'curl -H "X-API-Key: <ENV_SECRET_2>" https://api.example.com',
      "curl -H 'Auth-Token: <ENV_SECRET_3>'",
      'GET https://api.example.com/v1/items?api_key=<ENV_SECRET_4>&q=1',
      'https://acct.blob.core.windows.net/c/f?sv=2022-11-02&sig=<ENV_SECRET_5>&se=1'
    ].join('\n'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, input);
  });

  test('leaves ordinary query parameters and connection-string fields alone (#10)', function () {
    var input = [
      'https://api.example.com/search?page=2&sort=ascending&max_tokens=4096&model=gpt-4o&design=compact',
      'Server=db;Database=application;Trusted_Connection=True;',
      'https://api.example.com/?access_token=${ACCESS_TOKEN}&token=<ENV_SECRET_1>',
      'print("password: " + pw)'
    ].join('\n');
    var res = Core.createVault().sanitize(input, { redactEmails: false });
    assert.equal(res.sanitizedText, input);
  });

  test('leaves placeholders, variables, templates, plain URLs, paths, dummy and short values in assignments alone', function () {
    var input = [
      'API_KEY="${DB_API_KEY}"',
      'API_KEY="{{ secrets.api_key }}"',
      'API_KEY="<your key here>"',
      'API_KEY="<OPENAI_KEY_1>"',
      'API_SECRET=abc<EMAIL_1>def',
      'SECRET_URL="https://example.com/callback"',
      'SECRET_PATH=./config/secret.json',
      'PASSWORD=changeme',
      'PASSWORD="  abc  "'
    ].join('\n');
    var res = Core.createVault().sanitize(input, { redactEmails: false });
    assert.equal(res.sanitizedText, input);
    assert.equal(res.totalRedactions, 0);
    assert.equal(res.changed, false);
  });

  test('redacts a URL assignment that embeds credentials', function () {
    var res = Core.createVault().sanitize('SECRET_URL="https://user:pa55word@host.example"', { redactEmails: false });
    assert.equal(res.sanitizedText, 'SECRET_URL="https://user:<URL_PASSWORD_1>@host.example"');
  });

  test('does not re-redact a private key block that already holds a placeholder', function () {
    var block = F.PEM.replace('TESTONLYKEYMATERIAL', '<OPENAI_KEY_1>');
    var res = Core.createVault().sanitize(block);
    assert.equal(res.sanitizedText, block);
    assert.equal(res.totalRedactions, 0);
  });

  test('is idempotent: sanitizing sanitized text changes nothing', function () {
    var vault = Core.createVault();
    var first = vault.sanitize('OPENAI_API_KEY=' + F.OPENAI_KEY + '\nAuthorization: Bearer ' + F.BEARER + '\nhost 10.0.0.9');
    var second = vault.sanitize(first.sanitizedText);
    assert.equal(second.sanitizedText, first.sanitizedText);
    assert.equal(second.totalRedactions, 0);
  });

  test('maps a repeated secret to one placeholder and keeps numbering across calls', function () {
    var vault = Core.createVault();
    var res = vault.sanitize(F.EMAIL + ' cc ' + F.EMAIL + ' cc ops@example.org');
    assert.equal(res.sanitizedText, '<EMAIL_1> cc <EMAIL_1> cc <EMAIL_2>');
    assert.equal(res.totalRedactions, 3);
    assert.deepEqual(res.countsByCategory, { EMAIL: 3 });
    assert.deepEqual(res.placeholdersUsed, ['<EMAIL_1>', '<EMAIL_2>']);
    assert.equal(vault.sanitize('again ' + F.EMAIL).sanitizedText, 'again <EMAIL_1>');
    assert.equal(vault.sanitize('new team@example.net').sanitizedText, 'new <EMAIL_3>');
  });

  test('can keep emails and internal IPs when asked', function () {
    var input = 'mail ' + F.EMAIL + ' at 10.0.0.1';
    var res = Core.createVault().sanitize(input, { redactEmails: false, redactInternalIps: false });
    assert.equal(res.sanitizedText, input);
  });

  test('returns an empty result for empty or missing input', function () {
    [undefined, null, ''].forEach(function (input) {
      assert.deepEqual(Core.createVault().sanitize(input), {
        sanitizedText: '',
        changed: false,
        totalRedactions: 0,
        countsByCategory: {},
        placeholdersUsed: [],
        proActive: false,
        proGatedCustomRules: 0
      });
    });
  });

  test('stringifies non-string input', function () {
    var res = Core.createVault().sanitize(1234567);
    assert.equal(res.sanitizedText, '1234567');
    assert.equal(res.changed, false);
  });
});

test.describe('sanitize: Pro custom rules', function () {
  test('without a verified license, custom rules are skipped and counted as gated', function () {
    var vault = Core.createVault();
    var input = 'see https://api.corp.example and TCK-1234';
    var res = vault.sanitize(input, { companyDomains: ['corp.example'], customPatterns: ['TICKET::TCK-\\d{4}', 'x.example'] });
    assert.equal(res.sanitizedText, input);
    assert.equal(res.proActive, false);
    assert.equal(res.proGatedCustomRules, 3);
  });

  test('a non-array customPatterns option is ignored', function () {
    var res = Core.createVault().sanitize('plain', { customPatterns: 'TICKET::T\\d' });
    assert.equal(res.proGatedCustomRules, 0);
  });

  test('redacts company domains (wildcards, any subdomain, any case) after emails', async function () {
    var vault = await proVault();
    var res = vault.sanitize('ops@corp.example calls https://PAY.Corp.Example/v1 and db.acme.internal', {
      companyDomains: ['*.corp.example', '  ', null, 'acme.internal']
    });
    assert.equal(res.sanitizedText, '<EMAIL_1> calls https://<COMPANY_DOMAIN_1>/v1 and <COMPANY_DOMAIN_2>');
    assert.equal(res.proActive, true);
    assert.equal(res.proGatedCustomRules, 0);
  });

  test('applies NAME::regex rules, plain domain strings and rule objects', async function () {
    var vault = await proVault();
    var res = vault.sanitize('TCK-1234 X9 legacy.example EMP007 bdg-77 ZZ5', {
      customPatterns: [
        'ticket-id::TCK-\\d{4}',
        '9lives::X\\d',
        'legacy.example',
        { name: 'emp id', pattern: 'EMP\\d{3}', flags: 'x' },
        { category: 'badge', pattern: 'BDG-\\d+', flags: 'i' },
        { pattern: 'ZZ\\d' }
      ]
    });
    assert.equal(res.sanitizedText, '<TICKET_ID_1> <CUSTOM_RULE_1> <COMPANY_DOMAIN_1> <EMP_ID_1> <BADGE_1> <CUSTOM_RULE_2>');
    assert.deepEqual(res.countsByCategory, { TICKET_ID: 1, CUSTOM_RULE: 2, COMPANY_DOMAIN: 1, EMP_ID: 1, BADGE: 1 });
  });

  test('truncates long rule labels to 32 characters', async function () {
    var vault = await proVault();
    var res = vault.sanitize('Q7', { customPatterns: ['a very long label name that exceeds the limit::Q\\d'] });
    assert.equal(res.sanitizedText, '<A_VERY_LONG_LABEL_NAME_THAT_EXCE_1>');
  });

  test('skips invalid, empty and unusable rules without failing', async function () {
    var vault = await proVault();
    var input = 'keep this text';
    var res = vault.sanitize(input, {
      customPatterns: ['BROKEN::(', '   ', null, 42, { name: 'no pattern' }, { name: 'bad flags', pattern: 'keep', flags: 'gg' }, { name: 'bad', pattern: '[' }]
    });
    assert.equal(res.sanitizedText, input);
    assert.equal(res.totalRedactions, 0);
  });

  test('ignores empty matches and never re-redacts an existing placeholder', async function () {
    var vault = await proVault();
    var res = vault.sanitize('mail <EMAIL_1> now', {
      customPatterns: [{ name: 'maybe', pattern: 'q*' }, { name: 'angle', pattern: '<[A-Z_]+_\\d+>' }]
    });
    assert.equal(res.sanitizedText, 'mail <EMAIL_1> now');
    assert.equal(res.totalRedactions, 0);
  });
});

test.describe('sanitize: names and words to mask (#129)', function () {
  test('whole words only, any case, any whitespace between words; the same name twice keeps one placeholder', function () {
    var vault = Core.createVault();
    var res = vault.sanitize('Ask Acme Corp about Acmeville and AcmeCorp; ACME\n corp and Acme Corp agree', {
      namesToMask: ['Acme Corp', 'Acme']
    });
    assert.equal(res.sanitizedText, 'Ask <NAME_1> about Acmeville and AcmeCorp; <NAME_2> and <NAME_1> agree');
    assert.deepEqual(res.countsByCategory, { NAME: 3 });
    assert.equal(Core.CATEGORY_SEVERITY.NAME, 'MEDIUM');
    assert.equal(vault.restore(res.sanitizedText).restoredText, 'Ask Acme Corp about Acmeville and AcmeCorp; ACME\n corp and Acme Corp agree');
  });

  test('non-ASCII names, regex characters, names written without spaces and a name next to an e-mail address', function () {
    var vault = Core.createVault();
    var input = 'ZOË MÜLLER, Zoë Müllers, 请问王小明今天, the C++ Team, C++Teams, Jane <jane@example.com>';
    var res = vault.sanitize(input, { namesToMask: ['Zoë Müller', '王小明', 'C++ Team'] });
    assert.equal(res.sanitizedText, '<NAME_1>, Zoë Müllers, 请问<NAME_3>今天, the <NAME_2>, C++Teams, Jane <<EMAIL_1>>');
    var reply = vault.restore('Tell <NAME_3> that <NAME_1> agrees');
    assert.equal(reply.restoredText, 'Tell 王小明 that ZOË MÜLLER agrees');
  });

  test('a name never matches inside a placeholder; a symbol at an edge needs no word boundary', function () {
    var res = Core.createVault().sanitize('OPENAI <OPENAI_KEY_1> <NAME_9> NAME #team!', { namesToMask: ['OPENAI', 'NAME', '#team!'] });
    assert.equal(res.sanitizedText, '<NAME_1> <OPENAI_KEY_1> <NAME_9> <NAME_3> <NAME_2>');
  });

  test('free: the first three distinct entries apply and the rest count as gated; Pro applies all', async function () {
    var input = 'Ann, Bob, Cy, Dee and Eve';
    var names = [' ann ', '', null, 'Bob', 'ANN', 'Cy', 'Dee', 'Eve'];
    var free = Core.createVault().sanitize(input, { namesToMask: names });
    assert.equal(Core.FREE_NAMES_TO_MASK, 3);
    assert.equal(free.sanitizedText, '<NAME_1>, <NAME_2>, <NAME_3>, Dee and Eve');
    assert.equal(free.proGatedCustomRules, 2);
    var pro = (await proVault()).sanitize(input, { namesToMask: names });
    assert.equal(pro.totalRedactions, 5);
    assert.equal(pro.proGatedCustomRules, 0);
    assert.equal(Core.createVault().sanitize(input, { namesToMask: 'Ann' }).totalRedactions, 0);
  });

  test('a name or custom rule inside a secret value never un-masks the rest of it (#137)', async function () {
    // Tails are split so the repository holds no literal token.
    var tails = ['7Hq2mZ9x' + 'V4kR8tW1yB6n', '3f9a8b7c6d5e' + '4f3a2b1c0d9e8f7a6b5c', '9fK2xQ7m' + 'L4vN8pR3tW6y',
      'Y6nB3c' + 'D1fG5h', 'bPxRfiCY' + 'EXAMPLEKEYzz', 'q7Wm2Vb8' + 'Zt4Rn6Yp3Lc5', 'mT7xW4b' + 'R9yL1cH6'];
    var rows = [
      ['DB_PASSWORD=phoenix-' + tails[0], tails[0]],
      ['api_key: "phoenix-' + tails[1] + '"', tails[1]],
      ['export SECRET=Phoenix.' + tails[2], tails[2]],
      ['token = "q7Zx9LmP2vR8tK4w-phoenix-' + tails[3] + '"', tails[3]],
      ['aws_secret_access_key = wJalrXUtnFEMI/Phoenix/' + tails[4], tails[4]],
      ['{"token": "Kx9-Phoenix-' + tails[5] + '"}', tails[5]],
      ['https://cdn.example.com/f?sig=Pz8kQ2vN-Phoenix-' + tails[6], tails[6]],
      ['export API_SECRET="Jane Doe ' + tails[0] + '"', tails[0]]
    ];
    var pro = await proVault();
    rows.forEach(function (row) {
      assert.equal(Core.createVault().sanitize(row[0]).sanitizedText.indexOf(row[1]), -1, 'masked without names: ' + row[0]);
      var vault = Core.createVault();
      var res = vault.sanitize(row[0], { namesToMask: ['Phoenix', 'Jane Doe'] });
      assert.equal(res.sanitizedText.indexOf(row[1]), -1, 'masked with names: ' + res.sanitizedText);
      assert.equal(vault.restore(res.sanitizedText).restoredText, row[0]);
      var custom = pro.sanitize(row[0], { customPatterns: [{ name: 'PROJECT', pattern: 'phoenix|jane doe', flags: 'gi' }] });
      assert.equal(custom.sanitizedText.indexOf(row[1]), -1, 'masked with a custom rule: ' + custom.sanitizedText);
    });
    var mixed = Core.createVault().sanitize('Ticket from Jane Doe at Phoenix.\nDB_PASSWORD=phoenix-' + tails[0], {
      namesToMask: ['Phoenix', 'Jane Doe']
    });
    assert.equal(mixed.sanitizedText, 'Ticket from <NAME_1> at <NAME_2>.\nDB_PASSWORD=<ENV_SECRET_1>');
  });
});

test.describe('restore', function () {
  test('restores known placeholders and reports unknown ones once', function () {
    var vault = Core.createVault();
    var san = vault.sanitize('k=' + F.OPENAI_KEY);
    var res = vault.restore('use <OPENAI_KEY_1> and <OPENAI_KEY_1>, not <EMAIL_9> or <EMAIL_9> or <NOT_A_TOKEN>');
    assert.equal(san.sanitizedText, 'k=<OPENAI_KEY_1>');
    assert.equal(res.restoredText, 'use ' + F.OPENAI_KEY + ' and ' + F.OPENAI_KEY + ', not <EMAIL_9> or <EMAIL_9> or <NOT_A_TOKEN>');
    assert.equal(res.restoredCount, 2);
    assert.equal(res.changed, true);
    assert.deepEqual(res.unresolvedPlaceholders, ['<EMAIL_9>']);
  });

  test('an escaped placeholder gives its value back escaped the same way (#212)', function () {
    function restored(value, text) {
      var vault = Core.createVault();
      vault.tokenToSecret['<ENV_SECRET_1>'] = value;
      var res = vault.restore(text);
      assert.equal(res.restoredCount, 1, text);
      assert.deepEqual(res.unresolvedPlaceholders, []);
      return res.restoredText;
    }
    var PW = 'W1&n<t"e\'r>@%2é\ud83d\ude00#-_.~';
    ['<add value="%3CENV_SECRET_1%3E" />', '%3cENV_SECRET_1%3e', '%3CENV\\_SECRET\\_1%3E'].forEach(function (text) {
      assert.equal(decodeURIComponent(/(?:%|\w)[^" ]{20,}/.exec(restored(PW, text))[0]), PW, text);
    });
    assert.equal(new URL(restored(PW, 'https://u:%3CENV_SECRET_1%3E@h.example/?q=%3CENV%5FX')).hostname, 'h.example');
    assert.equal(restored(PW, '<add key="DbPassword" value="&lt;ENV_SECRET_1&gt;" />'),
      '<add key="DbPassword" value="W1&amp;n&lt;t&quot;e&#39;r&gt;@%2é\ud83d\ude00#-_.~" />');
    ['\\u003cENV_SECRET_1\\u003e', '\\u003CENV_SECRET_1\\u003E'].forEach(function (text) {
      assert.equal(JSON.parse('"' + restored(PW + '\\', text) + '"'), PW + '\\');
    });
    ['<ENV\\_SECRET\\_1>', '<ENV_SECRET\\_1>', '\\<ENV\\_SECRET\\_1\\>'].forEach(function (text) { assert.equal(restored(PW, text), PW, text); });
    // copied out of XML or a URL: escaped already
    [['x&amp;y9', 'x&amp;y9'], ['x&#38;y&lt;', 'x&#38;y&lt;'], ['x&amp;y&z', 'x&amp;amp;y&amp;z'], ['x&amp;y"z', 'x&amp;amp;y&quot;z'], ['x&y', 'x&amp;y']].forEach(function (c) {
      assert.equal(restored(c[0], '&lt;ENV_SECRET_1&gt;'), c[1]);
    });
    [['p%40ss', 'p%40ss'], ['p%4', 'p%254'], ['p%40s@', 'p%2540s%40'], ['p\ud83d@', 'p\ud83d%40']].forEach(function (c) {
      assert.equal(restored(c[0], '%3CENV_SECRET_1%3E'), c[1]);
    });
  });

  test('escaped text that is no placeholder of the vault stays; an unknown placeholder is named (#212)', function () {
    var vault = Core.createVault();
    vault.tokenToSecret['<ENV_SECRET_1>'] = 'Winter2026pwX';
    ['&lt;div&gt;', '%3Cscript%3E', '&lt;NOT_A_TOKEN&gt;', '<ENV_SECRET_1&gt;', '&lt;ENV_SECRET_1>', '%3CENV_SECRET_1&gt;', '\\u003cp\\u003e'].forEach(function (text) {
      assert.deepEqual(vault.restore(text), { restoredText: text, changed: false, restoredCount: 0, unresolvedPlaceholders: [] });
    });
    var unknown = '&lt;ENV_SECRET_9&gt; %3CENV_SECRET_9%3E <EMAIL\\_4> \\u003CDB_URI_2\\u003E';
    assert.deepEqual(vault.restore(unknown), { restoredText: unknown, changed: false, restoredCount: 0, unresolvedPlaceholders: ['<ENV_SECRET_9>', '<EMAIL_4>', '<DB_URI_2>'] });
  });

  test('an escaped placeholder is not masked as a secret of its own (#212)', function () {
    ['password="&lt;ENV_SECRET_1&gt;"', '<add key="DbPassword" value="&lt;ENV_SECRET_1&gt;" />', 'postgres://u:%3CENV_SECRET_1%3E@h/db', 'DB_PASSWORD=<ENV\\_SECRET\\_1>'].forEach(function (text) {
      assert.equal(Core.createVault().sanitize(text).sanitizedText, text);
    });
  });

  test('returns an empty result for empty or missing input and leaves text without placeholders unchanged', function () {
    var vault = Core.createVault();
    [undefined, null, ''].forEach(function (input) {
      assert.deepEqual(vault.restore(input), { restoredText: '', changed: false, restoredCount: 0, unresolvedPlaceholders: [] });
    });
    assert.deepEqual(vault.restore('plain'), { restoredText: 'plain', changed: false, restoredCount: 0, unresolvedPlaceholders: [] });
  });
});

test.describe('session vault', function () {
  test('size, entries, masked previews and clear', function () {
    var vault = Core.createVault();
    vault.sanitize('DATABASE_URL=' + F.DB_URI + ' owner ' + F.EMAIL);
    assert.equal(vault.size(), 2);
    assert.deepEqual(vault.entries(), [
      { placeholder: '<DB_URI_1>', category: 'DB_URI', severity: 'CRITICAL', preview: 'post••••••••pp', length: F.DB_URI.length },
      { placeholder: '<EMAIL_1>', category: 'EMAIL', severity: 'MEDIUM', preview: 'de••••••••io', length: F.EMAIL.length }
    ]);
    assert.deepEqual(vault.getMaskedPreview('<EMAIL_1>'), { token: '<EMAIL_1>', category: 'EMAIL', maskedValue: 'de••••••••io' });
    vault.clear();
    assert.equal(vault.size(), 0);
    assert.equal(vault.getMaskedPreview('<EMAIL_1>'), null);
    assert.equal(vault.getMaskedPreview(''), null);
    assert.equal(vault.sanitize('x ' + F.EMAIL).sanitizedText, 'x <EMAIL_1>', 'numbering restarts after clear()');
  });

  test('entries and previews fall back for placeholders loaded without metadata', function () {
    var vault = Core.createVault();
    vault.tokenToSecret['<LEGACY_TOKEN_3>'] = 'legacy-value-123';
    vault.tokenToSecret['<DB_URI_7>'] = 'mysql://a:b@c';
    vault.tokenMeta['<DB_URI_7>'] = { category: 'DB_URI' };
    vault.tokenToSecret['<NOTE_1>'] = 'abc';
    vault.tokenMeta['<NOTE_1>'] = { category: 'NOTE', severity: 'LOW' };
    assert.deepEqual(vault.entries().map(function (e) { return [e.placeholder, e.category, e.severity, e.preview]; }), [
      ['<LEGACY_TOKEN_3>', 'SECRET', 'HIGH', 'le••••••••23'],
      ['<DB_URI_7>', 'DB_URI', 'CRITICAL', '••••••••'],
      ['<NOTE_1>', 'NOTE', 'LOW', '••••••••']
    ]);
    assert.deepEqual(vault.getMaskedPreview('<LEGACY_TOKEN_3>'), { token: '<LEGACY_TOKEN_3>', category: 'LEGACY_TOKEN', maskedValue: 'le••••••••23' });
  });

  test('new placeholders skip numbers already taken in a loaded vault and reuse a matching one', function () {
    var vault = Core.createVault();
    vault.tokenToSecret['<EMAIL_1>'] = 'someone@else.example';
    vault.tokenToSecret['<EMAIL_2>'] = 'same@person.example';
    assert.equal(vault.sanitize('new@person.example').sanitizedText, '<EMAIL_3>');
    var reuse = Core.createVault();
    reuse.tokenToSecret['<EMAIL_1>'] = 'same@person.example';
    assert.equal(reuse.sanitize('same@person.example').sanitizedText, '<EMAIL_1>');
    assert.equal(reuse.size(), 1);
  });

  test('maskSecretPreview reveals nothing below 16 characters and never more than a quarter (#21)', function () {
    for (var len = 1; len <= 64; len++) {
      var secret = Array.from({ length: len }, function (_, i) { return String.fromCharCode(65 + (i % 26)); }).join('');
      var preview = Core.maskSecretPreview(secret);
      var revealed = preview.replace(/•/g, '').length;
      assert.ok(revealed <= (len < 16 ? 0 : Math.floor(len / 4)), len + ' chars reveal ' + revealed);
      assert.ok(preview.indexOf('••••••••') !== -1);
    }
    assert.equal(Core.maskSecretPreview('Tr0ub4dor9'), '••••••••');
    assert.equal(Core.maskSecretPreview('abcdefghijklmnop'), 'ab••••••••op');
    assert.equal(Core.maskSecretPreview('sk-proj-0123456789abcdefghijklmnopqrstuv'), 'sk-p••••••••uv');
    assert.equal(Core.maskSecretPreview(undefined), '••••••••');
    assert.equal(Core.maskSecretPreview('-----BEGIN RSA PRIVATE KEY-----\r\nMIIE\r\n-----END'), '-----BEGIN RSA PRIVATE … [REDACTED BLOCK]');
  });
});

test.describe('license verification (Gumroad, stubbed)', function () {
  test('normalizes keys and refuses offline key checks', function () {
    assert.equal(Core.normalizeLicenseKey('  KEY-1  '), 'KEY-1');
    assert.equal(Core.normalizeLicenseKey(null), '');
    assert.deepEqual(Core.verifyLicenseKey('   '), { valid: false, reason: 'empty' });
    assert.deepEqual(Core.verifyLicenseKey('SHIELDPRO-OLD-OFFLINE-KEY'), { valid: false, reason: 'gumroad_verification_required' });
  });

  test('rejects empty and too-short keys and reports a missing fetch, without any request', async function () {
    var gumroad = gumroadFake.createFakeGumroad();
    var vault = Core.createVault();
    await h.withFetch(gumroad.fetch, async function () {
      assert.deepEqual(await vault.verifyGumroadLicense('  '), { valid: false, reason: 'empty' });
      assert.deepEqual(await vault.verifyGumroadLicense('SHORT'), { valid: false, reason: 'invalid' });
    });
    await h.withFetch(undefined, async function () {
      assert.deepEqual(await vault.verifyGumroadLicense(KEYS.PRO), { valid: false, reason: 'network_error' });
    });
    assert.equal(gumroad.calls.length, 0);
    assert.equal(vault.isPro(), false);
  });

  test('a PasteShield Pro key unlocks Pro with one verify request carrying the canonical product_id', async function () {
    var gumroad = gumroadFake.createFakeGumroad();
    var vault = Core.createVault();
    var res = await h.withFetch(gumroad.fetch, function () { return vault.verifyGumroadLicense('  ' + KEYS.PRO + '  '); });
    assert.deepEqual(res, { valid: true, mode: 'gumroad', prefix: 'SHIELDPRO', tier: 'pro' });
    assert.equal(vault.isPro(), true);
    assert.deepEqual(vault.licenseStatus, res);
    assert.deepEqual(gumroad.calls, [{
      url: gumroadFake.VERIFY_URL,
      method: 'POST',
      contentType: 'application/x-www-form-urlencoded',
      form: {
        product_id: gumroadFake.PRODUCT_IDS['pasteshield-pro'],
        product_permalink: 'pasteshield-pro',
        license_key: KEYS.PRO,
        increment_uses_count: 'false'
      }
    }]);
  });

  test('a CraftLeaf All-Access key unlocks Pro after the PasteShield Pro check fails', async function () {
    var gumroad = gumroadFake.createFakeGumroad();
    var vault = Core.createVault();
    var res = await h.withFetch(gumroad.fetch, function () { return vault.verifyGumroadLicense(KEYS.ALL_ACCESS); });
    assert.deepEqual(res, { valid: true, mode: 'gumroad', prefix: 'STUDIOALL', tier: 'all-access' });
    assert.equal(vault.isPro(), true);
    assert.deepEqual(gumroad.calls.map(function (c) { return [c.form.product_permalink, c.form.product_id]; }), [
      ['pasteshield-pro', gumroadFake.PRODUCT_IDS['pasteshield-pro']],
      ['craftleaf-all-access', gumroadFake.PRODUCT_IDS['craftleaf-all-access']]
    ]);
  });

  test('an unknown key stays on the free tier', async function () {
    var vault = Core.createVault();
    var res = await h.withFetch(gumroadFake.createFakeGumroad().fetch, function () { return vault.verifyGumroadLicense(KEYS.UNKNOWN); });
    assert.deepEqual(res, { valid: false, reason: 'invalid' });
    assert.deepEqual(vault.licenseStatus, { valid: false, reason: 'invalid' });
    assert.equal(vault.isPro(), false);
  });

  test('a refunded purchase revokes Pro', async function () {
    var vault = await proVault();
    var res = await h.withFetch(gumroadFake.createFakeGumroad().fetch, function () { return vault.verifyGumroadLicense(KEYS.REFUNDED); });
    assert.deepEqual(res, { valid: false, reason: 'refunded' });
    assert.equal(vault.isPro(), false);
  });

  test('charged-back or disputed purchases count as refunded, for either product', async function () {
    var cases = [
      ['pasteshield-pro', { chargebacked: true }],
      ['pasteshield-pro', { disputed: true }],
      ['craftleaf-all-access', { refunded: true }]
    ];
    for (var i = 0; i < cases.length; i++) {
      var target = cases[i][0];
      var flags = cases[i][1];
      var stub = gumroadReplying(function (permalink) {
        if (permalink !== target) return { success: false };
        return { success: true, purchase: Object.assign({ product_id: gumroadFake.PRODUCT_IDS[permalink], permalink: permalink }, flags) };
      });
      var vault = await proVault();
      var res = await h.withFetch(stub.fetch, function () { return vault.verifyGumroadLicense(KEYS.PRO); });
      assert.deepEqual(res, { valid: false, reason: 'refunded' }, target + ' ' + JSON.stringify(flags));
      assert.equal(vault.isPro(), false);
    }
  });

  test('a purchase of another product is rejected, by product_id or (without one) by permalink', async function () {
    var replies = [
      function (permalink) { return { success: true, purchase: { product_id: 'OTHER-PRODUCT', permalink: permalink } }; },
      function () { return { success: true, purchase: { permalink: 'some-other-product' } }; },
      function () { return { success: false }; },
      function () { return null; }
    ];
    for (var i = 0; i < replies.length; i++) {
      var vault = Core.createVault();
      var res = await h.withFetch(gumroadReplying(replies[i]).fetch, function () { return vault.verifyGumroadLicense(KEYS.PRO); });
      assert.deepEqual(res, { valid: false, reason: 'invalid' }, 'reply #' + i);
      assert.equal(vault.isPro(), false);
    }
  });

  test('accepts a successful purchase identified only by its permalink, or without purchase details', async function () {
    var replies = [
      function (permalink) { return { success: true, purchase: { permalink: permalink } }; },
      function () { return { success: true }; }
    ];
    for (var i = 0; i < replies.length; i++) {
      var vault = Core.createVault();
      var res = await h.withFetch(gumroadReplying(replies[i]).fetch, function () { return vault.verifyGumroadLicense(KEYS.PRO); });
      assert.equal(res.valid, true, 'reply #' + i);
      assert.equal(vault.isPro(), true);
    }
  });

  test('a network failure reports network_error and keeps the current license state', async function () {
    var vault = await proVault();
    var before = vault.licenseStatus;
    var res = await h.withFetch(async function () { throw new TypeError('fetch failed'); }, function () {
      return vault.verifyGumroadLicense(KEYS.PRO);
    });
    assert.deepEqual(res, { valid: false, reason: 'network_error' });
    assert.equal(vault.licenseStatus, before);
    assert.equal(vault.isPro(), true);
  });

  test('activateLicense (offline) and deactivateLicense always end Pro', async function () {
    var vault = await proVault();
    assert.deepEqual(vault.activateLicense('SHIELDPRO-OFFLINE'), { valid: false, reason: 'gumroad_verification_required' });
    assert.equal(vault.isPro(), false);
    var other = await proVault();
    other.deactivateLicense();
    assert.equal(other.isPro(), false);
    assert.deepEqual(other.licenseStatus, { valid: false, reason: 'deactivated' });
  });
});

test.describe('buildContextPack (Pro)', function () {
  test('requires a verified Pro license', function () {
    assert.deepEqual(Core.createVault().buildContextPack([{ path: 'a.js', content: 'x' }]), {
      allowed: false,
      reason: 'PRO_LICENSE_REQUIRED',
      markdown: ''
    });
  });

  test('bundles files with shared placeholders, fence languages and a redaction summary', async function () {
    var vault = await proVault();
    var pack = vault.buildContextPack([
      { path: 'src/config.ts', content: 'export const key = "' + F.OPENAI_KEY + '";\n\n' },
      { path: '.env.local', content: 'OPENAI_API_KEY=' + F.OPENAI_KEY + '\nOWNER=' + F.EMAIL },
      { path: 'Dockerfile', content: 'FROM node:22' },
      { path: 'notes.unknownext', content: 'plain notes', language: 'markdown' },
      null,
      { content: 'host 10.0.0.7' }
    ]);
    assert.equal(pack.allowed, true);
    assert.equal(pack.filesCount, 6);
    assert.equal(pack.totalRedactions, 4);
    assert.deepEqual(Object.assign({}, pack.countsByCategory), { OPENAI_KEY: 2, EMAIL: 1, INTERNAL_IP: 1 });
    var md = pack.markdown;
    assert.match(md, /^# PasteShield Sanitized AI Context Pack\n/);
    assert.match(md, /- \*\*Files Bundled:\*\* 6\n- \*\*Total Secrets Redacted Locally:\*\* 4\n/);
    assert.ok(md.includes('| `src/config.ts` | 1 | `<OPENAI_KEY_1>` |'));
    assert.ok(md.includes('| `.env.local` | 2 | `<OPENAI_KEY_1>`, `<EMAIL_1>` |'));
    assert.ok(md.includes('| `Dockerfile` | 0 | _clean_ |'));
    assert.ok(md.includes('| `file_5` | 0 | _clean_ |'));
    assert.ok(md.includes('### File: `src/config.ts`\n\n```typescript\nexport const key = "<OPENAI_KEY_1>";\n```'));
    assert.ok(md.includes('### File: `.env.local`\n\n```dotenv\nOPENAI_API_KEY=<OPENAI_KEY_1>\nOWNER=<EMAIL_1>\n```'));
    assert.ok(md.includes('### File: `Dockerfile`\n\n```text\nFROM node:22\n```'));
    assert.ok(md.includes('### File: `notes.unknownext`\n\n```markdown\nplain notes\n```'));
    assert.ok(md.includes('### File: `file_6`\n\n```text\nhost <INTERNAL_IP_1>\n```'));
    assert.ok(!md.includes(F.OPENAI_KEY) && !md.includes(F.EMAIL));
    assert.equal(vault.restore('<OPENAI_KEY_1>').restoredText, F.OPENAI_KEY, 'the pack shares the session vault');
  });

  test('infers fence languages from file extensions', async function () {
    var vault = await proVault();
    var langs = { 'a.py': 'python', 'b.yml': 'yaml', 'c.go': 'go', 'd.rs': 'rust', 'e.mjs': 'javascript', f: 'text', '': 'text' };
    // '' stands for a path value that stringifies to an empty name (here an empty array).
    var files = Object.keys(langs).map(function (p) { return { path: p ? p : [], content: 'x' }; });
    var md = vault.buildContextPack(files, {}).markdown;
    Object.keys(langs).forEach(function (p) {
      assert.ok(md.includes('### File: `' + p + '`\n\n```' + langs[p] + '\n'), p + ' -> ' + langs[p]);
    });
  });

  test('an empty or invalid file list gives an empty pack', async function () {
    var vault = await proVault();
    var pack = vault.buildContextPack('not a list');
    assert.equal(pack.filesCount, 0);
    assert.equal(pack.totalRedactions, 0);
  });
});

test.describe('buildSecretAuditReport (Pro)', function () {
  test('requires a verified Pro license', function () {
    assert.deepEqual(Core.createVault().buildSecretAuditReport([{ path: 'a', content: F.EMAIL }]), {
      allowed: false,
      reason: 'PRO_LICENSE_REQUIRED',
      findings: [],
      markdown: ''
    });
  });

  test('lists masked findings per file and line, never the raw secret', async function () {
    var vault = await proVault();
    var longLine = 'x'.repeat(4000) + ' ' + F.GITHUB_PAT;
    var report = vault.buildSecretAuditReport([
      { path: 'deploy.yaml', content: 'name: app\n\nDATABASE_URL=' + F.DB_URI + '\n' + longLine },
      { content: 'mail ' + F.EMAIL },
      null
    ]);
    assert.equal(report.allowed, true);
    assert.equal(report.scannedCount, 3);
    assert.equal(report.findingsCount, 3);
    assert.deepEqual([report.findings[1].line, report.findings[1].category], [4, 'GITHUB_TOKEN'], 'long lines too (#190)');
    assert.deepEqual([report.findings[0], report.findings[2]], [
      { path: 'deploy.yaml', line: 3, category: 'DB_URI', severity: 'CRITICAL', placeholder: '<DB_URI_1>', maskedPreview: 'post••••••••pp' },
      { path: 'unknown', line: 1, category: 'EMAIL', severity: 'MEDIUM', placeholder: '<EMAIL_1>', maskedPreview: 'de••••••••io' }
    ]);
    assert.ok(report.markdown.includes('## Status: ACTION REQUIRED ⚠️'));
    assert.ok(report.markdown.includes('| **CRITICAL** | `deploy.yaml:3` | `DB_URI` | `<DB_URI_1>` | `post••••••••pp` |'));
    assert.ok(report.markdown.includes('## Recommended Remediation Checklist'));
    assert.ok(!report.markdown.includes(F.DB_URI));
    assert.equal(vault.size(), 0, 'a scratch vault is used unless syncToSessionVault is set');
  });

  test('escapes pipes in masked previews so the Markdown table stays intact', async function () {
    var vault = await proVault();
    var report = vault.buildSecretAuditReport([{ path: 'p', content: 'API_SECRET=a|cdefghijklmnopq|' }]);
    assert.equal(report.findings[0].maskedPreview, 'a|••••••••q|');
    assert.ok(report.markdown.includes('`a\\|••••••••q\\|`'));
  });

  test('reports CLEAN when nothing is found', async function () {
    var vault = await proVault();
    var report = vault.buildSecretAuditReport([{ path: 'readme.md', content: 'nothing here' }], { licenseKey: 'ignored' });
    assert.equal(report.findingsCount, 0);
    assert.ok(report.markdown.includes('## Status: CLEAN ✅'));
    assert.equal(vault.buildSecretAuditReport('not a list').scannedCount, 0);
    var partial = vault.buildSecretAuditReport([{ path: 'readme.md', content: 'nothing here' }], { notRead: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }).markdown;
    assert.match(partial, /\*\*Not Read:\*\* 7 \(a, b, c, d, e, \+2 more\)[^]*Status: INCOMPLETE/, 'a scan that left files out is not CLEAN (#190)');
    assert.doesNotMatch(partial, /CLEAN/);
  });

  test('in diff mode only added lines are scanned', async function () {
    var vault = await proVault();
    var diff = [
      '--- a/owners.txt',
      '+++ b/owners.txt',
      '-owner old@example.org',
      '+owner new@example.org'
    ].join('\n');
    var report = vault.buildSecretAuditReport([{ path: 'git-diff', content: diff }], { diffAddedOnly: true });
    assert.deepEqual(report.findings.map(function (f) { return f.line; }), [4]);
    var all = vault.buildSecretAuditReport([{ path: 'git-diff', content: diff }]);
    assert.deepEqual(all.findings.map(function (f) { return f.line; }), [3, 4]);
  });

  test('in diff mode an added line is read without its + marker (#2)', async function () {
    var vault = await proVault();
    var diff = ['+++ b/app.env', '-API_SECRET=removedValue1', '+API_SECRET=addedValue22', '+'].join('\n');
    var report = vault.buildSecretAuditReport([{ path: 'git-diff', content: diff }], { diffAddedOnly: true });
    assert.deepEqual(report.findings.map(function (f) { return [f.line, f.category, f.maskedPreview]; }), [[3, 'ENV_SECRET', '••••••••']]);
  });

  test('the audit report finds every multi-line private key once at its first added line (#157)', async function () {
    var vault = await proVault();
    var plus = function (block) { return block.split('\n').map(function (l) { return '+' + l; }); };
    var diff = ['+++ b/keys.txt', '-API_SECRET=removedValue1'].concat(plus(F.PGP), '+API_SECRET=addedValue22', plus(F.PGP), plus(F.PPK)).join('\n');
    var report = vault.buildSecretAuditReport([{ path: 'git-diff', content: diff }], { diffAddedOnly: true });
    var pgpLines = F.PGP.split('\n').length;
    assert.deepEqual(report.findings.map(function (f) { return [f.line, f.placeholder]; }), [
      [3, '<PRIVATE_KEY_BLOCK_1>'], [3 + pgpLines, '<ENV_SECRET_1>'], [4 + pgpLines, '<PRIVATE_KEY_BLOCK_1>'],
      [4 + 2 * pgpLines + F.PPK.split('\n').indexOf('Private-Lines: 1'), '<PRIVATE_KEY_BLOCK_2>']
    ]);
    assert.doesNotMatch(report.markdown, /pgpKEY|privKEY/);
  });

  test('reports file lines for diff scan targets (#7)', async function () {
    var vault = await proVault();
    var targets = Core.diffToScanTargets(['+++ b/src/app.js', '@@ -3,0 +4 @@', '+owner new@example.org'].join('\n'));
    var report = vault.buildSecretAuditReport(targets);
    assert.deepEqual(report.findings.map(function (f) { return [f.path, f.line]; }), [['src/app.js', 4]]);
  });

  test('applies the verified Pro custom rules without touching the session vault (#1)', async function () {
    var vault = await proVault();
    var report = vault.buildSecretAuditReport([{ path: 'deploy.yaml', content: 'ingress: https://billing.corp.example/settle\nticket: FINOPS-4096' }], {
      companyDomains: ['corp.example'],
      customPatterns: ['CORP_TICKET::FINOPS-\\d{4}']
    });
    assert.deepEqual(report.findings.map(function (f) { return [f.line, f.category, f.severity, f.placeholder]; }), [
      [1, 'COMPANY_DOMAIN', 'HIGH', '<COMPANY_DOMAIN_1>'],
      [2, 'CORP_TICKET', 'HIGH', '<CORP_TICKET_1>']
    ]);
    assert.equal(vault.size(), 0, 'the session vault is left alone');
  });

  test('syncToSessionVault scans with the session vault, so its placeholders persist', async function () {
    var vault = await proVault();
    var report = vault.buildSecretAuditReport([{ path: 'a.txt', content: 'id TCK-1234' }], {
      syncToSessionVault: true,
      customPatterns: ['TICKET::TCK-\\d{4}']
    });
    assert.deepEqual(report.findings.map(function (f) { return [f.category, f.severity, f.placeholder]; }), [['TICKET', 'HIGH', '<TICKET_1>']]);
    assert.equal(vault.restore('<TICKET_1>').restoredText, 'TCK-1234');
  });

  test('copes with a session vault whose placeholders have lost their value and metadata', async function () {
    var vault = await proVault();
    vault.secretToToken['EMAIL\u0000' + F.EMAIL] = '<EMAIL_9>';
    var report = vault.buildSecretAuditReport([{ path: 'a.txt', content: F.EMAIL }], { syncToSessionVault: true });
    assert.deepEqual(report.findings, [
      { path: 'a.txt', line: 1, category: 'SECRET', severity: 'HIGH', placeholder: '<EMAIL_9>', maskedPreview: '••••••••' }
    ]);
  });
});

test.describe('parsePolicyConfig', function () {
  test('reads a team policy from JSON text or an object', function () {
    var policy = {
      teamName: 'Payments',
      redactEmails: false,
      redactInternalIps: true,
      entropy: undefined,
      redactPersonalData: false,
      redactPhones: true,
      blockPreCommitOnSecret: false,
      companyDomains: [' corp.example ', '', null, 'acme.internal'],
      customPatterns: ['T::T\\d', { name: 'X', pattern: 'X\\d' }]
    };
    var expected = {
      valid: true,
      teamName: 'Payments',
      redactEmails: false,
      redactInternalIps: true,
      entropy: undefined,
      redactPersonalData: false,
      redactPhones: true,
      blockPreCommitOnSecret: false,
      companyDomains: ['corp.example', 'acme.internal'],
      customPatterns: policy.customPatterns,
      problems: []
    };
    assert.deepEqual(Core.parsePolicyConfig(JSON.stringify(policy)), expected);
    assert.deepEqual(Core.parsePolicyConfig('\uFEFF' + JSON.stringify(policy)), expected, 'a byte order mark is not an error');
    var fromObject = Core.parsePolicyConfig(policy);
    assert.deepEqual(fromObject, expected);
    assert.notEqual(fromObject.customPatterns, policy.customPatterns, 'patterns are copied');
  });

  test('defaults: no team name, flags left to the caller, pre-commit blocking on', function () {
    assert.deepEqual(Core.parsePolicyConfig({ redactEmails: 'yes', companyDomains: 'corp.example', customPatterns: {} }), {
      valid: true,
      teamName: '',
      redactEmails: undefined,
      redactInternalIps: undefined,
      entropy: undefined,
      redactPersonalData: undefined,
      redactPhones: undefined,
      blockPreCommitOnSecret: true,
      companyDomains: [],
      customPatterns: [],
      problems: ['companyDomains is not a list', 'customPatterns is not a list']
    });
  });

  test('marks unparsable or non-object policies invalid', function () {
    var invalid = { valid: false, companyDomains: [], customPatterns: [], redactEmails: undefined, redactInternalIps: undefined, entropy: undefined };
    [['{not json', 'not valid JSON'], ['null', 'not a JSON object'], ['42', 'not a JSON object'], [null, 'not a JSON object'], [7, 'not a JSON object']].forEach(function (c) {
      assert.deepEqual(Core.parsePolicyConfig(c[0]), Object.assign({ problems: [c[1]] }, invalid), String(c[0]));
    });
  });

  test('rulesNotApplied names what cannot be used, and custom rules only with Pro (#207)', function () {
    var options = {
      policyProblems: ['p.json: not valid JSON'],
      customPatterns: ['TICKET::T-(', 'OK::T-\\d', { name: 'STAFF', pattern: '[' }, { name: 'EMPTY' }]
    };
    assert.deepEqual(Core.rulesNotApplied(options, false), ['p.json: not valid JSON']);
    assert.deepEqual(Core.rulesNotApplied(options, true), [
      'p.json: not valid JSON', 'TICKET: Unterminated group', 'STAFF: Unterminated character class', 'EMPTY: no pattern'
    ]);
    assert.deepEqual(Core.rulesNotApplied({}, true), []);
    var vault = Core.createVault();
    vault.isPro = function () { return true; };
    assert.match(vault.buildSecretAuditReport([{ path: 'a', content: F.EMAIL }], options).markdown, /Rules Not Applied:\*\* 4[^]*Status: ACTION REQUIRED/);
  });
});

test.describe('module environments', function () {
  test('registers itself as globalThis.PasteShieldCore and as the CommonJS export', function () {
    var fresh = h.loadFresh(h.CORE_PATH);
    assert.equal(globalThis.PasteShieldCore, fresh);
    assert.equal(typeof fresh.createVault, 'function');
    assert.equal(fresh.VERSION, JSON.parse(fs.readFileSync(path.join(h.ROOT, 'package.json'), 'utf8')).version);
  });

  test('attaches to window when globalThis is missing (older browsers)', function () {
    var win = {};
    var fresh = h.loadFresh(h.CORE_PATH, { hideGlobals: ['globalThis'], defineGlobals: { window: win } });
    assert.equal(win.PasteShieldCore, fresh);
  });

  test('falls back to the script `this` when neither globalThis nor window exists', function () {
    var before = globalThis.PasteShieldCore;
    var fresh = h.loadFresh(h.CORE_PATH, { hideGlobals: ['globalThis'] });
    assert.equal(typeof fresh.createVault, 'function');
    assert.equal(globalThis.PasteShieldCore, before, 'the real global object is left alone');
  });

  test('without WeakMap, Pro can never unlock (fails closed) and license calls still work', async function () {
    var fresh = h.loadFresh(h.CORE_PATH, { hideGlobals: ['WeakMap'] });
    var vault = fresh.createVault();
    var gumroad = gumroadFake.createFakeGumroad();
    await h.withFetch(gumroad.fetch, async function () {
      assert.equal((await vault.verifyGumroadLicense(KEYS.PRO)).valid, true);
      assert.equal(vault.isPro(), false);
      assert.equal((await vault.verifyGumroadLicense(KEYS.ALL_ACCESS)).valid, true);
      assert.equal(vault.isPro(), false);
      assert.deepEqual(await vault.verifyGumroadLicense(KEYS.REFUNDED), { valid: false, reason: 'refunded' });
      var stub = gumroadReplying(function (permalink) {
        return permalink === 'craftleaf-all-access' ? { success: true, purchase: { refunded: true } } : { success: false };
      });
      await h.withFetch(stub.fetch, async function () {
        assert.deepEqual(await vault.verifyGumroadLicense(KEYS.ALL_ACCESS), { valid: false, reason: 'refunded' });
      });
    });
    vault.activateLicense('x');
    vault.deactivateLicense();
    assert.equal(vault.isPro(), false);
    var res = vault.sanitize('see corp.example', { companyDomains: ['corp.example'] });
    assert.equal(res.proGatedCustomRules, 1);
  });
});

test.describe('parseUnifiedDiff / diffToScanTargets (#7)', function () {
  test('maps added lines of each file to their new-file line numbers', function () {
    var diff = [
      'diff --git a/src/app.js b/src/app.js',
      'index 1111111..2222222 100644',
      '--- a/src/app.js',
      '+++ b/src/app.js',
      '@@ -2,3 +2,4 @@ function main() {',
      ' line2',
      '-old3',
      '+new3',
      '+new4',
      ' line5',
      '\\ No newline at end of file',
      '@@ -10,3 +11,3 @@',
      ' ctx11',
      '',
      '+++ not a header: an added line that starts with ++',
      '--- not a header: a removed line that starts with --',
      'diff --git "a/sp ace.txt" "b/sp ace.txt"',
      'new file mode 100644',
      '--- /dev/null',
      '+++ "b/sp ace.txt"',
      '@@ -0,0 +1 @@',
      '+only',
      'diff --git a/gone.txt b/gone.txt',
      'deleted file mode 100644',
      '--- a/gone.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
      'diff --git a/logo.png b/logo.png',
      'Binary files differ'
    ].join('\n');
    assert.deepEqual(Core.parseUnifiedDiff(diff), [
      { path: 'src/app.js', addedLines: [{ line: 3, text: 'new3' }, { line: 4, text: 'new4' }, { line: 13, text: '++ not a header: an added line that starts with ++' }] },
      { path: 'sp ace.txt', addedLines: [{ line: 1, text: 'only' }] },
      { path: 'gone.txt', addedLines: [] },
      { path: 'logo.png', addedLines: [] }
    ]);
    assert.deepEqual(Core.diffToScanTargets(diff).map(function (t) { return [t.path, t.lineNumbers]; }), [
      ['src/app.js', [3, 4, 13]],
      ['sp ace.txt', [1]]
    ]);
  });

  test('reads plain diff -u output, headerless additions and empty input', function () {
    var plain = [
      '--- old/a.txt\t2026-12-08 01:00:00',
      '+++ new/a.txt\t2026-12-08 01:00:01',
      ' keep',
      '+added',
      '--- old/b.txt',
      '+++ /dev/null',
      '-removed'
    ].join('\n');
    assert.deepEqual(Core.parseUnifiedDiff(plain), [
      { path: 'new/a.txt', addedLines: [{ line: 2, text: 'added' }] },
      { path: '', addedLines: [] }
    ]);
    assert.deepEqual(Core.parseUnifiedDiff('+loose\n@@ -1 +1 @@\n+x'), [{ path: '', addedLines: [{ line: 1, text: 'loose' }, { line: 1, text: 'x' }] }]);
    assert.deepEqual(Core.parseUnifiedDiff('@@ -1 +5 @@\n+y'), [{ path: '', addedLines: [{ line: 5, text: 'y' }] }]);
    assert.deepEqual(Core.parseUnifiedDiff(undefined), []);
    assert.deepEqual(Core.diffToScanTargets('+z', 'staged'), [{ path: 'staged', content: 'z', lineNumbers: [1] }]);
    assert.deepEqual(Core.diffToScanTargets('+z'), [{ path: 'diff', content: 'z', lineNumbers: [1] }]);
  });
});

test('provider tokens with a fixed prefix are redacted in bare, quoted, header and URL positions (#18)', function () {
  Object.keys(F.PROVIDER_TOKENS).forEach(function (name) {
    var token = F.PROVIDER_TOKENS[name];
    var text = [
      token,
      'client = Client("' + token + '")',
      'curl -H "token: ' + token + '" https://x.example/',
      'https://api.example.com/v1?id=' + token + '&page=2',
      'Can you check why this token fails? ' + token + '.'
    ].join('\n');
    var vault = Core.createVault();
    var res = vault.sanitize(text);
    assert.equal(res.sanitizedText.indexOf(token), -1, name + ' leaked: ' + res.sanitizedText);
    assert.equal(res.totalRedactions, 5, name);
    assert.equal(res.placeholdersUsed.length, 1, name + ' is masked whole everywhere');
    assert.equal(vault.restore(res.sanitizedText).restoredText, text, name);
  });
  var telegramUrl = 'https://api.telegram.org/bot' + F.PROVIDER_TOKENS.telegram + '/getMe';
  assert.equal(Core.createVault().sanitize(telegramUrl).sanitizedText, 'https://api.telegram.org/bot<ENV_SECRET_1>/getMe');
});

test('type names and environment-variable reads after a secret name stay; real values nearby are redacted (#33)', function () {
  var code = [
    'interface Cfg {', '  secret: string;', '  apiKey: number;', '  password: boolean;', '}',
    'struct Creds { secret: String, api_key: Option<String> }',
    'class Settings(BaseModel):', '    password: SecretStr', '    secret: Optional[str] = None',
    'const secret = process.env.SECRET;', 'const apiKey = import.meta.env.VITE_API_KEY;',
    'secret = os.environ["SECRET"]', 'password = os.getenv("DB_PASSWORD")', 'api_key = ENV.fetch("API_KEY")',
    'String secret = System.getenv("SECRET");', 'token = Deno.env.get("TOKEN")'
  ].join('\n');
  var res = Core.createVault().sanitize(code, { redactEmails: false });
  assert.equal(res.sanitizedText, code);
  var mixed = Core.createVault().sanitize('secret: string\nsecret: Str1ngVal9\nPASSWORD=hunter22x\nsecret: "abcDEF123456"', { redactEmails: false });
  assert.equal(mixed.sanitizedText, 'secret: string\nsecret: <ENV_SECRET_2>\nPASSWORD=<ENV_SECRET_3>\nsecret: "<ENV_SECRET_1>"');
});

test('calls, members of code objects and same-named variables after a secret name stay; look-alike values are redacted (#45)', function () {
  var code = [
    'let password = String::new();', 'password = getpass.getpass()', 'api_key = config.get("api_key")',
    'secret = settings.SECRET_KEY', 'const password = req.body.password;', 'self.api_key = api_key',
    'password = input("Password: ")', 'api_secret: ctx?.secrets?.apiSecretValue', 'token = request.headers.get("Authorization")'
  ].join('\n');
  assert.equal(Core.createVault().sanitize(code, { redactEmails: false }).sanitizedText, code);
  var values = Core.createVault().sanitize('DB_PASSWORD=my.secret_pw\nPASSWORD=Hunter(2)x\nsecret = "getpass.getpass()"', { redactEmails: false });
  assert.equal(values.sanitizedText, 'DB_PASSWORD=<ENV_SECRET_2>\nPASSWORD=<ENV_SECRET_3>\nsecret = "<ENV_SECRET_1>"');
});

test('secrets in XML elements and key/name + value attributes are redacted and restored; look-alikes stay (#46)', async function () {
  var secrets = [
    '<server><username>deploy</username><password>Mvn_Pw_7c4e91</password></server>',
    '<add key="ApiKey" value="Net_Key_5d2a8f" />', '<entry key="db.password">Props_Pw_3b6e</entry>',
    "<property name='password' value='Spring_Pw_8a1c'/>", '<client_secret>Oauth_Sec_2f9d</client_secret>'
  ].join('\n');
  var vault = Core.createVault();
  var res = vault.sanitize(secrets, { redactEmails: false });
  assert.equal(res.countsByCategory.ENV_SECRET, 5);
  assert.doesNotMatch(res.sanitizedText, /_Pw_|_Key_|_Sec_/);
  assert.equal(vault.restore(res.sanitizedText).restoredText, secrets);
  assert.equal(Core.createVault().sanitize(res.sanitizedText).sanitizedText, res.sanitizedText);
  var lookAlikes = [
    '<password>${env.MVN_PASSWORD}</password>', '<passwordPolicy>strict-mode</passwordPolicy>',
    '<add key="Theme" value="dark-mode" />', '<add key="TokenLifetime" value="3600000" />', '<input name="password" value="">'
  ].join('\n');
  assert.equal(Core.createVault().sanitize(lookAlikes).sanitizedText, lookAlikes);
  var report = (await proVault()).buildSecretAuditReport([{ path: 'settings.xml', content: lookAlikes + '\n' + secrets }]);
  assert.deepEqual(report.findings.map(function (f) { return f.line; }), [6, 7, 8, 9, 10]);
});

test('passwords written in prose are redacted and restored; prose and code without one stay (#62)', function () {
  var secrets = [
    'The password is Tr0ub4dor3xq so log in', 'the staging db password is: Stg-Pw_7731.', 'Password for root is P@ssw0rd!',
    'my pw was reset to Welcome2024', 'Password - Kx9#mQ2v', 'use password Adm1n!pass for admin',
    'The passphrase was "correct horse battery staple"', 'enter the new pwd `hunter-22b`'
  ].join('\n');
  var vault = Core.createVault();
  var res = vault.sanitize(secrets, { redactEmails: false });
  assert.equal(res.countsByCategory.ENV_SECRET, 8);
  assert.equal(res.sanitizedText.split('\n')[1], 'the staging db password is: <ENV_SECRET_2>.');
  assert.doesNotMatch(res.sanitizedText, /Tr0ub|Stg-Pw|P@ss|Welcome|Kx9|Adm1n|horse|hunter/);
  assert.equal(vault.restore(res.sanitizedText).restoredText, secrets);
  assert.equal(Core.createVault().sanitize(res.sanitizedText).sanitizedText, res.sanitizedText);
  var prose = [
    'Password is required', 'the password is incorrect', 'your password is too short', 'The password is stored in the vault',
    'password is $DB_PASS', 'the password is DB_PASSWORD', 'password is SHA256-hashed', 'the pwd is /home/bob/x1',
    'if password is None:', 'assert password is hashed_pw', 'the password is config.db_pass1', "password is ''",
    'Password - see the wiki', 'sign in with password authentication', 'the password is %APP_PW%', 'the password is <ENV_SECRET_9>'
  ].join('\n');
  assert.equal(Core.createVault().sanitize(prose).sanitizedText, prose);
  ['password is '.repeat(60000), 'use password '.repeat(50000) + 'x'.repeat(300000)].forEach(function (text) {
    var started = cpuMs();
    Core.createVault().sanitize(text);
    assert.ok(cpuMs() - started < 2000, 'took ' + Math.round(cpuMs() - started) + ' ms');
  });
});

test('Redis server, config, sentinel and ACL passwords are redacted and restored; prose stays (#153)', function () {
  var secrets = [
    'requirepass Summer2026!AcmeConf', 'masterauth Summer2026!AcmeMaster  # replica',
    'user default on >Summer2026!AcmeAcl ~* +@all',
    '    command: ["redis-server", "--requirepass", "Summer2026!AcmeJson"]',
    '    command: redis-server --appendonly yes --requirepass "Summer2026!AcmeQuoted"',
    'valkey-server --masterauth=Summer2026!AcmeEq', 'sentinel auth-pass mymaster Summer2026!Sentinel',
    'redis-cli ACL SETUSER alice on >Summer2026!AclSet <Summer2026!AclOld ~cached:* +get',
    'docker run app --password "Summer2026!Plain" && ["mysql", "--password", "Summer2026!Array"]'
  ].join('\n');
  var vault = Core.createVault();
  var res = vault.sanitize(secrets);
  assert.equal(res.countsByCategory.CLI_PASSWORD, 11);
  assert.doesNotMatch(res.sanitizedText, /Summer2026/);
  assert.match(res.sanitizedText, /^requirepass <CLI_PASSWORD_\d+>\nmasterauth <CLI_PASSWORD_\d+>  # replica\nuser default on ><CLI_PASSWORD_\d+> ~\* \+@all$/m);
  assert.equal(vault.restore(res.sanitizedText).restoredText, secrets);
  var prose = [
    'set requirepass in redis.conf', 'requirepass is set in redis.conf', 'requirepass "$REDIS_PASSWORD"',
    'user default on nopass ~* +@all', 'user input > output', 'ACL SETUSER bob on nopass'
  ].join('\n');
  assert.equal(Core.createVault().sanitize(prose).sanitizedText, prose);
});

test('a masked token after "user <word>" is not read as a Redis ACL password (#196)', function () {
  var token = 'gh' + 'p_' + 'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0dF3hJ6';
  ['user token ', 'user deploy: ', 'user token: ', 'user token on ', 'ACL SETUSER bob on '].forEach(function (lead) {
    var vault = Core.createVault();
    var masked = vault.sanitize(lead + token).sanitizedText;
    assert.equal(masked, lead + '<GITHUB_TOKEN_1>');
    assert.equal(vault.restore(masked).restoredText, lead + token);
  });
  var pair = 'user alice >Summer2026!Acl ' + token + ':*';
  assert.equal(Core.createVault().sanitize(pair).sanitizedText, 'user alice ><CLI_PASSWORD_1> <GITHUB_TOKEN_1>:*');
  var prose = 'user guide <https://example.com/docs>\nuser list <id>';
  assert.equal(Core.createVault().sanitize(prose).sanitizedText, prose);
  assert.equal(Core.createVault().sanitize('user Jane <jane.fake@example.com>').sanitizedText, 'user Jane <<EMAIL_1>>');
});

test('a Redis ACL password is masked whole, with or without ACL words, also when it holds < or > (#196)', function () {
  [
    'user alice >%P', 'user alice <%P', 'user alice on >%P', 'user alice off <%P', 'user alice >%P nopass', 'user alice resetpass >%P',
    'user alice >%P ~cached:*', 'user alice >%P +get', 'user alice >%P -@all', 'user alice >%P &news.*', 'ACL SETUSER alice >%P'
  ].forEach(function (line) {
    ['Summer2026!Acl', 'Sum<mer>2026', 'Sum>mer2026'].forEach(function (password) {
      var vault = Core.createVault();
      var masked = vault.sanitize(line.replace('%P', password)).sanitizedText;
      assert.equal(masked, line.replace('%P', '<CLI_PASSWORD_1>'));
      assert.equal(vault.restore(masked).restoredText, line.replace('%P', password));
    });
  });
  assert.equal(Core.createVault().sanitize('user alice <Sum2026> on').sanitizedText, 'user alice <<CLI_PASSWORD_1> on');
});

test('secret constants given as call arguments, compound assignments and Dockerfile ENV are redacted (#154)', function () {
  var secrets = [
    "define( 'DB_PASSWORD', 'Winter2026!WpConf' );", 'define("DB_PASSWORD", "Winter2026!WpDq");',
    "define('SMTP_PASS', 'Winter2026!WpSmtp'); define('AUTH_KEY', 'k9#Qz!x 7v@Lm2');",
    "os.environ.setdefault('DB_PASSWORD', 'Winter2026!PySet')", "config.set('db.password', 'Winter2026!CfgSet')",
    "ENV.fetch('API_KEY', 'Winter2026!RbFetch')", "process.env.DB_PASSWORD ??= 'Winter2026!Nullish';",
    'settings.api_token ||= "Winter2026!OrEq"', 'ENV ADMIN_PASSWORD Winter2026!DockerEnv', 'ENV ADMIN_PASSWORD=Winter2026!DockerEq',
    'db_password ??= Winter2026!Bare'
  ].join('\n');
  var vault = Core.createVault();
  var res = vault.sanitize(secrets);
  assert.equal(res.countsByCategory.ENV_SECRET, 12);
  assert.doesNotMatch(res.sanitizedText, /Winter2026|k9#Qz/);
  assert.match(res.sanitizedText, /^define\( 'DB_PASSWORD', '<ENV_SECRET_\d+>' \);$/m);
  assert.equal(vault.restore(res.sanitizedText).restoredText, secrets);
  var code = [
    "define('DB_PASSWORD', getenv('DB_PASSWORD'));", "define('WP_DEBUG', true);", "define('NONCE_SALT', 'put your unique phrase here');",
    "t('password', 'Enter your password')", "form.field('password', 'password')", "define('DB_NAME', 'wordpress_db');",
    'ENV APP_HOME /srv/app', 'ENV DB_PASSWORD $DB_PASSWORD', 'secret_key ??= secret_key'
  ].join('\n');
  assert.equal(Core.createVault().sanitize(code).sanitizedText, code);
});

test('SQL statements that set a password are redacted and restored; hashes, NULL and parameters stay (#155)', function () {
  var secrets = [
    "CREATE USER 'app'@'%' IDENTIFIED BY 'Winter2026!SqlCreate';", "GRANT ALL ON app.* TO 'app'@'%' IDENTIFIED BY 'Winter2026!SqlGrant';",
    'CREATE USER app IDENTIFIED BY Winter2026Oracle;', 'CREATE USER app2 IDENTIFIED BY Winter2026Ora2 DEFAULT TABLESPACE users;',
    "SET PASSWORD FOR 'app'@'%' = 'Winter2026!SqlSet';", "SET PASSWORD = PASSWORD('Winter2026!OldFn');",
    "CREATE ROLE app LOGIN PASSWORD 'Winter2026!PgRole';", "ALTER USER app WITH PASSWORD 'Winter2026!PgAlter';",
    "alter user 'x'@'%' identified with mysql_native_password by 'Winter2026!Native';",
    "create role ro with login encrypted password 'Winter2026!Enc' valid until 'infinity';"
  ].join('\n');
  var vault = Core.createVault();
  var res = vault.sanitize(secrets);
  assert.equal(res.countsByCategory.CLI_PASSWORD, 10);
  assert.doesNotMatch(res.sanitizedText, /Winter2026/);
  assert.match(res.sanitizedText, /^CREATE USER app2 IDENTIFIED BY <CLI_PASSWORD_\d+> DEFAULT TABLESPACE users;$/m);
  assert.equal(vault.restore(res.sanitizedText).restoredText, secrets);
  var kept = [
    "CREATE USER 'h'@'%' IDENTIFIED BY PASSWORD '*6BB4837EB74329105EE4568DDA7DC67ED2CA2AD9';",
    "SET PASSWORD FOR 'h'@'%' = '*6BB4837EB74329105EE4568DDA7DC67ED2CA2AD9';", 'ALTER ROLE app PASSWORD NULL;',
    'the IDENTIFIED BY clause sets it', 'cur.execute("CREATE USER %s IDENTIFIED BY %s", (u, p))',
    "cur.execute(\"CREATE USER app IDENTIFIED BY '%s'\")", "CREATE USER app IDENTIFIED BY '${DB_PASS}';"
  ].join('\n');
  assert.equal(Core.createVault().sanitize(kept).sanitizedText, kept);
  ['CREATE USER a '.repeat(30000), 'IDENTIFIED BY '.repeat(30000), 'SET PASSWORD FOR '.repeat(30000)].forEach(function (text) {
    var started = cpuMs();
    Core.createVault().sanitize(text);
    assert.ok(cpuMs() - started < 2000, 'took ' + Math.round(cpuMs() - started) + ' ms');
  });
});

test('YAML secrets behind an anchor, a tag or a block scalar are redacted; anchors, aliases and tags stay (#156)', function () {
  var secrets = [
    'x-db-password: &db_password Tr0ub4dor-Horse80', 'services:', '  db:', '    environment:', '      POSTGRES_PASSWORD: *db_password',
    'smtp_password: &smtp Tr0ub4dor-Horse81', 'password: &pw "Tr0ub4dor-Horse82"', 'password: !!str Tr0ub4dor-Horse83',
    'password: |', '  Tr0ub4dor-Horse84', 'api_token: >- # rotated', '  Tr0ub4dor-Horse85', 'stringData:',
    '  - client_secret: |2+\r', '      Tr0ub4dor-Horse86\r', '\r', '      Tr0ub4dor-Horse87\r', '    password: |',
    '      Tr0ub4dor-Horse88', '      $FALLBACK', '    name: app', 'notes: |', '  Tr0ub4dor-not-a-secret'
  ].join('\n');
  var vault = Core.createVault();
  var res = vault.sanitize(secrets);
  assert.equal(res.countsByCategory.ENV_SECRET, 9);
  assert.doesNotMatch(res.sanitizedText, /Horse8/);
  assert.match(res.sanitizedText, /^x-db-password: &db_password <ENV_SECRET_\d+>$/m);
  assert.match(res.sanitizedText, /^password: !!str <ENV_SECRET_\d+>\npassword: \|\n  <ENV_SECRET_\d+>\napi_token: >- # rotated\n/m);
  assert.match(res.sanitizedText, /POSTGRES_PASSWORD: \*db_password\n/);
  assert.match(res.sanitizedText, /\$FALLBACK\n    name: app\nnotes: \|\n  Tr0ub4dor-not-a-secret$/);
  assert.equal(vault.restore(res.sanitizedText).restoredText, secrets);
  var kept = ['password: !secret wifi_password', 'db_password: !Ref DbPasswordParam', 'token: |', 'password: &pw', 'max_tokens: |', '  1000 tokens'].join('\n');
  assert.equal(Core.createVault().sanitize(kept).sanitizedText, kept);
});

test('PowerShell and Windows command-line passwords are redacted and restored; variables and prompts stay (#159)', function () {
  var secrets = [
    '$pw = ConvertTo-SecureString "Tr0ub4dor-Horse81" -AsPlainText -Force',
    "$pw = ConvertTo-SecureString -String 'Tr0ub4dor-Horse82' -AsPlainText -Force",
    '$cred = New-Object System.Management.Automation.PSCredential("admin", (ConvertTo-SecureString "Tr0ub4dor-Horse83" -AsPlainText -Force))',
    'New-LocalUser -Name svc -Password (ConvertTo-SecureString "Tr0ub4dor-Horse84" -AsPlainText -Force)',
    '$s = convertto-securestring -AsPlainText -Force -String "Tr0ub4dor-Horse85"',
    'Invoke-Sqlcmd -ServerInstance db -Username sa -Password "Tr0ub4dor-Horse86" -Query "select 1"',
    'Connect-Thing -User a -Password Tr0ub4dor-Horse87', 'Publish-Module -Name X -NuGetApiKey:oy2Horse88abc',
    'cmdkey /generic:fs01 /user:svc /pass:Tr0ub4dor-Horse89', 'psexec \\\\host -u admin -p Tr0ub4dor-Horse90 cmd',
    'PsExec64.exe \\\\host -p "Tr0ub4dor-Horse91" cmd', 'rabbitmqctl add_user app Tr0ub4dor-Horse92',
    'rabbitmqctl -n rabbit@h change_password "admin" Tr0ub4dor-Horse93'
  ].join('\n');
  var vault = Core.createVault();
  var res = vault.sanitize(secrets);
  assert.equal(res.countsByCategory.CLI_PASSWORD, 13);
  assert.doesNotMatch(res.sanitizedText, /Horse/);
  assert.match(res.sanitizedText, /^\$pw = ConvertTo-SecureString "<CLI_PASSWORD_\d+>" -AsPlainText -Force$/m);
  assert.match(res.sanitizedText, /^cmdkey \/generic:fs01 \/user:svc \/pass:<CLI_PASSWORD_\d+>$/m);
  assert.equal(vault.restore(res.sanitizedText).restoredText, secrets);
  var kept = [
    'Connect-Thing -Password $pw', 'New-LocalUser -Password (Read-Host -AsSecureString)', 'ConvertTo-SecureString $plain -AsPlainText',
    'ConvertTo-SecureString "Tr0ub4dor-Horse99"', 'psexec \\\\host -u admin -p', 'Pass -Password and -Token to the cmdlet',
    'rabbitmqctl add_user app', 'cmdkey /list'
  ].join('\n');
  assert.equal(Core.createVault().sanitize(kept).sanitizedText, kept);
  ['ConvertTo-SecureString '.repeat(30000), 'cmdkey '.repeat(30000), 'psexec '.repeat(30000), 'rabbitmqctl add_user '.repeat(30000),
    ' -Password'.repeat(30000)].forEach(function (text) {
    var started = cpuMs();
    Core.createVault().sanitize(text);
    assert.ok(cpuMs() - started < 2000, 'took ' + Math.round(cpuMs() - started) + ' ms');
  });
});

test('PGP private key blocks and PuTTY .ppk keys are redacted whole and restored (#157)', function () {
  var ppk2 = F.PPK.replace('File-3: ssh-ed25519', 'File-2: ssh-rsa').replace(/\n/g, '\r\n');
  [F.PGP, F.PPK, ppk2].forEach(function (key) {
    var vault = Core.createVault();
    var res = vault.sanitize('key:\n' + key + '\nend');
    assert.equal(res.countsByCategory.PRIVATE_KEY_BLOCK, 1);
    assert.doesNotMatch(res.sanitizedText, /pgpKEY|privKEY|Private-MAC/);
    assert.equal(vault.restore(res.sanitizedText).restoredText, 'key:\n' + key + '\nend');
  });
  var ppk = Core.createVault().sanitize(F.PPK);
  assert.match(ppk.sanitizedText, /^PuTTY-User-Key-File-3: ssh-ed25519\n[\s\S]*Public-Lines: 2\n[\s\S]*TESTONLYpublic\w*\n<PRIVATE_KEY_BLOCK_1>$/);
  assert.equal(Core.maskSecretPreview(F.PPK.slice(F.PPK.indexOf('Private-Lines'))), 'Private-Lines: 1 … [REDACTED BLOCK]');
  var notPutty = 'Private-Lines: 1\nQUJDREVGR0hJSktMTU5P\n';
  assert.equal(Core.createVault().sanitize(notPutty).sanitizedText, notPutty);
});

test('secret-named keys with no = or : before a quoted value, Make ?= / := / += and Apache SetEnv are redacted (#158)', function () {
  var secrets = [
    'signingConfigs {', '    release {', '        storeFile file("release.jks")', '        storePassword "Tr0ub4dor-Horse81"',
    '        keyAlias "upload"', "        keyPassword 'Tr0ub4dor-Horse82'", '    }', '}', 'storePassword("Tr0ub4dor-Horse83")',
    'credentials {', '    username "deploy"', '    password "Tr0ub4dor-Horse84"', '}',
    'proxy_set_header X-Api-Key "Tr0ub4dor-Horse85";', 'SetEnv DB_PASSWORD Tr0ub4dor-Horse86', 'set :password, "Tr0ub4dor-Horse87"',
    'DB_PASSWORD ?= Tr0ub4dor-Horse88', 'API_TOKEN := Tr0ub4dor-Horse89', 'SECRET_KEY += Tr0ub4dor-Horse90',
    'API_TOKEN := "Tr0ub4dor-Horse91"', 'password := "Tr0ub4dor-Horse92"', 'client.setPassword("Tr0ub4dor-Horse93")'
  ].join('\n');
  var vault = Core.createVault();
  var res = vault.sanitize(secrets);
  assert.equal(res.countsByCategory.ENV_SECRET, 13);
  assert.doesNotMatch(res.sanitizedText, /Horse/);
  assert.match(res.sanitizedText, /^ {8}storePassword "<ENV_SECRET_\d+>"$/m);
  assert.match(res.sanitizedText, /^storePassword\("<ENV_SECRET_\d+>"\)$/m);
  assert.match(res.sanitizedText, /^set :password, "<ENV_SECRET_\d+>"$/m);
  assert.match(res.sanitizedText, /^API_TOKEN := <ENV_SECRET_\d+>$/m);
  assert.equal(vault.restore(res.sanitizedText).restoredText, secrets);
  var kept = [
    '// password "is required"', 'token ?= $(shell cat .token)', 'keyAlias "upload"', 'storePassword "android"',
    'f.label :password, "Password confirmation"', 'getPassword("admin-user")', 'config.GetSecret("prod-db-creds")',
    'GET_TOKEN "scope-read"', 'assert_equal token, "abcdefgh1"', 'curl -u me:$PASSWORD "mydb_name1"', 'apiKey := *flagKey',
    'token := &cfg.Token1', 'password := r.FormValue("password")', 'storePassword System.getenv("KS_PASS")',
    "CREATE USER 'h'@'%' IDENTIFIED BY PASSWORD '*6BB4837EB74329105EE4568DDA7DC67ED2CA2AD9';", 'SetEnv APP_ENV production'
  ].join('\n');
  assert.equal(Core.createVault().sanitize(kept).sanitizedText, kept);
  ['storePassword '.repeat(30000), 'a'.repeat(200000), 'x.'.repeat(100000), ':password, '.repeat(30000)].forEach(function (text) {
    var started = cpuMs();
    Core.createVault().sanitize(text);
    assert.ok(cpuMs() - started < 2000, 'took ' + Math.round(cpuMs() - started) + ' ms');
  });
});

test('secrets behind a quoted, symbol or subscript key are redacted and restored; reads, comparisons and rules stay (#163)', function () {
  var secrets = [
    'os.environ["DB_PASSWORD"] = "Tr0ub4dor-Horse81"', "app.config['SECRET_KEY'] = 'Tr0ub4dor-Horse82'", 'config["api_key"] = "Tr0ub4dor-Horse83"',
    'process.env["DB_PASSWORD"] = `Tr0ub4dor-Horse84`', 'process.env["DB_PASSWORD"] ??= "Tr0ub4dor-Horse85"', 'ENV["DB_PASSWORD"] ||= "Tr0ub4dor-Horse86"',
    "$config['password'] = 'Tr0ub4dor-Horse87';", "$db['default'][ 'pass' ] = 'Tr0ub4dor-Horse88';", "'password' => 'Tr0ub4dor-Horse89',",
    '{"password" => "Tr0ub4dor-Horse90", :api_token => "Tr0ub4dor-Horse91"}', "config[:db][:password] = 'Tr0ub4dor-Horse92'",
    "$cfg{password} = 'Tr0ub4dor-Horse93';", 'Configuration["Redis:Password"] = @"Tr0ub4dor-Horse94";', 'os.environ["API_TOKEN"] = b"Tr0ub4dor-Horse95"',
    `'password' => 'Tr0ub4dor\\'"Horse96',`
  ].join('\n');
  var vault = Core.createVault();
  var res = vault.sanitize(secrets);
  assert.equal(res.countsByCategory.ENV_SECRET, 16);
  assert.doesNotMatch(res.sanitizedText, /Horse/);
  assert.match(res.sanitizedText, /^os\.environ\["DB_PASSWORD"\] = "<ENV_SECRET_\d+>"$/m);
  assert.match(res.sanitizedText, /^\{"password" => "<ENV_SECRET_\d+>", :api_token => "<ENV_SECRET_\d+>"\}$/m);
  assert.equal(vault.restore(res.sanitizedText).restoredText, secrets);
  var kept = [
    'x = os.environ["DB_PASSWORD"]', 'if config["password"] == "Tr0ub4dor-Horse81":', "config['password'] === 'Tr0ub4dor-Horse81'",
    "'password' => $password,", `'password' => "$password",`, "'password' => 'required|min:8',", "'password' => 'nullable|string|confirmed',",
    "'password' => 'hashed',", 'items.map(password => "Tr0ub4dor-Horse81")', "'max_tokens' => 'unlimited',", ':password => params[:password]',
    'x["password"] = y["password"]', '"password" => "#{pw_value}"', '$_ENV["DB_PASSWORD"] = "short"'
  ].join('\n');
  assert.equal(Core.createVault().sanitize(kept).sanitizedText, kept);
  ['["password"]='.repeat(25000), "'password' => ".repeat(20000), '['.repeat(300000), '{ '.repeat(150000), ':password'.repeat(30000), '["' + 'password'.repeat(30000),
    `'password' => "`.repeat(20000), `["password"] = '\\`.repeat(20000)].forEach(function (text) {
    var started = cpuMs();
    Core.createVault().sanitize(text);
    assert.ok(cpuMs() - started < 2000, text.slice(0, 20) + ' took ' + Math.round(cpuMs() - started) + ' ms');
  });
});

test('secrets in typed declarations and prefixed, quote-holding or escaped strings are redacted and restored; code stays (#164)', function () {
  var secrets = [
    'password: str = "Tr0ub4dor-Horse81"', 'api_key: Optional[str] = "Tr0ub4dor-Horse82"', 'api_key: str | None = "Tr0ub4dor-Horse83"',
    "let password: string = 'Tr0ub4dor-Horse84';", "private readonly apiKey?: string = 'Tr0ub4dor-Horse85';", 'val password: String? = "Tr0ub4dor-Horse86"',
    'const API_KEY: &str = "Tr0ub4dor-Horse87";', "static API_KEY: &'static str = r#\"Tr0ub4dor-Horse88\"#;", 'const KEY_SECRET: &[u8] = b"Tr0ub4dor-Horse89";',
    'const apiKey string = "Tr0ub4dor-Horse90"', 'const char password[] = "Tr0ub4dor-Horse91";', "DECLARE @password NVARCHAR(50) = N'Tr0ub4dor-Horse92'",
    'NSString *apiKey = @"Tr0ub4dor-Horse93";', 'password = """Tr0ub4dor-Horse94"""', `"password": "Tr0ub4dor'Horse95",`, '"password": "Tr0ub4dor\\"Horse96",',
    'token = f"Tr0ub4dor-Horse97-{suffix}"', 'curl -d "{\\"password\\": \\"Tr0ub4dor-Horse98\\"}" https://api.example.com'
  ].join('\n');
  var vault = Core.createVault();
  var res = vault.sanitize(secrets);
  assert.equal(res.countsByCategory.ENV_SECRET, 18);
  assert.doesNotMatch(res.sanitizedText, /Horse/);
  assert.match(res.sanitizedText, /^api_key: str \| None = "<ENV_SECRET_\d+>"$/m);
  assert.match(res.sanitizedText, /^password = """<ENV_SECRET_\d+>"""$/m);
  assert.match(res.sanitizedText, /\{\\"password\\": \\"<ENV_SECRET_\d+>\\"\}/);
  assert.equal(vault.restore(res.sanitizedText).restoredText, secrets);
  var kept = [
    'secret: string;', 'password: str = get_password()', 'password: str = ""', "token: string = 'short'", 'password: string == "Tr0ub4dor-Horse81"',
    'function f(token: string, label = "Some label")', '{ token: string, name: "Some name" }', `"UPDATE u SET password = '" + hash + "' WHERE id = 1"`,
    `'{"password": "' + pw + '"}'`, `"password='" . $hash . "'"`, `'Enter password: ' + ask("it") + ' more'`, 'token = f"{user}.{part}"', 'token = $"{user}:{part}"',
    `"password: str"; x = "it's a label"`, '"password=" DB_VALUE_MACRO "&retry=1"', 'a YAML `token:` and then `DB_PASS` too', '"{\\"password\\": \\"\\"}"'
  ].join('\n');
  assert.equal(Core.createVault().sanitize(kept).sanitizedText, kept);
  ['password: string '.repeat(20000), 'password: a[b]'.repeat(20000), 'password = "'.repeat(25000), `password = "\\`.repeat(25000),
    '\\'.repeat(300000), '\\"password'.repeat(30000), '\\"password\\": \\"'.repeat(20000)].forEach(function (text) {
    var started = cpuMs();
    Core.createVault().sanitize(text);
    assert.ok(cpuMs() - started < 2000, text.slice(0, 20) + ' took ' + Math.round(cpuMs() - started) + ' ms');
  });
});

test('decodeText tells the encoding by its mark or its NULs and refuses what is padded with NULs (#220)', function () {
  var read = function (bytes) { var d = Core.decodeText(Buffer.from(bytes)); return d && [d.text, d.encoding, d.mark]; };
  assert.deepEqual(read([0xff, 0xfe, 0x61, 0]), ['a', 'utf-16le', true]);
  assert.deepEqual(read([0xfe, 0xff, 0, 0x61]), ['a', 'utf-16be', true]);
  assert.deepEqual(read([0xef, 0xbb, 0xbf, 0x61]), ['a', 'utf-8', true]);
  assert.deepEqual(read([0xef, 0xbb, 0x61]), ['\ufffda', 'utf-8', false]);
  assert.deepEqual(read('abcdefghi\0'), ['abcdefghi\0', 'utf-8', false]);
  assert.equal(read('abcdef' + '\0'.repeat(6)), null);
});

test('text in two encodings, as `>>` in Windows PowerShell leaves it, is read line by line; other files are read as before (#224)', function () {
  var utf8 = function (text) { return Buffer.from(text); };
  var le = function (text) { return Buffer.from(text, 'utf16le'); };
  var be = function (text) { return le(text).swap16(); };
  var read = function (parts) { var d = Core.decodeText(Buffer.concat(parts)); return d && [d.text, d.encoding, d.mark]; };
  var env = 'NAME=app\nPORT=8080\n';
  var added = 'DB_PASSWORD=' + 'Abcd3fgh!' + 'Jklm92\r\n';
  [le, be].forEach(function (wide) {
    ['A=1\n', 'A=12\n', 'name\r\n', env, env.repeat(20), '# 数据库\nA=1\n'].forEach(function (first) {
      assert.deepEqual(read([utf8(first), wide(added)]), [first + added, 'utf-8', false], first);
      assert.deepEqual(read([utf8(first), wide('\ufeff' + added)]), [first + added, 'utf-8', false], 'inner mark, ' + first);
      assert.deepEqual(read([wide('\ufeff' + first), utf8(added)]), [first + added, 'utf-8', false], 'UTF-8 last, ' + first);
      assert.deepEqual(read([utf8(first), wide(added), utf8(first), wide(added)]), [first + added + first + added, 'utf-8', false], 'four parts, ' + first);
    });
    assert.deepEqual(read([wide('上文的数据库配置 A=1\n')]), ['上文的数据库配置 A=1\n', wide === le ? 'utf-16le' : 'utf-16be', false]);
    assert.deepEqual(read([wide(env), utf8(added)]), [env + added, 'utf-8', false]);
    assert.deepEqual(read([wide('\ufeffA=1'), utf8(added)]), ['A=1' + added, 'utf-8', false]);
    ['上一需要的数据库配置\r\n说明上下文\r\n', '扡摣晥桧\nA=1\n', env].forEach(function (text) {
      assert.deepEqual(read([wide('\ufeff' + text)]), [text, wide === le ? 'utf-16le' : 'utf-16be', true]);
    });
  });
  // without a line feed between them
  ['A=1', 'A=12', 'abcdefgh', 'NAME=app'].forEach(function (first) {
    assert.deepEqual(read([utf8(env + first), le(added)]), [env + first + added, 'utf-8', false], first);
  });
  assert.deepEqual(read([utf8('\ufeff' + env), le(added)]), [env + added, 'utf-8', true]);
  assert.deepEqual(read([utf8(env), le('数据库密码配置\r\n' + added)]), [env + '数据库密码配置\r\n' + added, 'utf-8', false]);
  assert.deepEqual(read([]), ['', 'utf-8', false]);
  assert.equal(read([utf8('bplist00'), be('Some long title in a property list'.repeat(9)), Buffer.from([8, 9])]), null);
  // enough text in the one encoding does not make up for bytes in the other
  assert.equal(read([utf8(env), le(env.repeat(20)), utf8('\x01\x02\x03\x04\n')]), null);
  assert.equal(read([utf8(env.repeat(20)), le('\x01\x02\x03\x04 abc\n')]), null);
  [utf8(env.repeat(20000) + '\0'), utf8('\n\0'.repeat(200000)), le('字'.repeat(300000) + 'A'), Buffer.concat([utf8('a'.repeat(300000)), le(added)]),
    le('\ufeff' + 'A=字字字字字'.repeat(50000)), Buffer.concat(Array(8000).fill(Buffer.concat([utf8(env), le(added)]))), Buffer.from('fffe4100'.repeat(80000), 'hex')
  ].forEach(function (bytes, i) {
    var started = cpuMs();
    Core.decodeText(bytes);
    assert.ok(cpuMs() - started < 2000, 'sample ' + i + ' took ' + Math.round(cpuMs() - started) + ' ms');
  });
});

test('secrets in Android build fields and VB, PL/SQL, Ada, C++ and Zig declarations are redacted and restored; code stays (#221)', function () {
  // V stands for the made-up password
  var lines = [
    'buildConfigField "String", "API_KEY", "\\"V\\""', 'buildConfigField("String", "API_KEY", "\\"V\\"")', `buildConfigField 'String', 'apiKey', '"V"'`,
    'Dim password As String = "V"', 'Const DB_PASSWORD As String = "V"', 'Private dbPassword As String * 20 = "V"',
    "v_password VARCHAR2(50) := 'V';", "v_password CONSTANT VARCHAR2(50 CHAR) NOT NULL := 'V';", 'std::string password{"V"};',
    'const password: []const u8 = "V";', 'const password: [:0]const u8 = "V";', 'Password : constant String := "V";', 'DbPassword : String(1..14) := "V";'
  ];
  lines.forEach(function (line) {
    var secret = line.replace('V"', 'Tr0ub4dor-Horse81"').replace("'V'", "'Tr0ub4dor-Horse81'").replace('V\\', 'Tr0ub4dor-Horse81\\');
    var vault = Core.createVault();
    var res = vault.sanitize(secret);
    assert.equal(res.sanitizedText, secret.replace('Tr0ub4dor-Horse81', '<ENV_SECRET_1>'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, secret);
  });
  var kept = [
    'Dim passwordLength As Integer = 12', 'Dim password As String = ""', 'buildConfigField "String", "API_URL", "\\"https://example.com\\""',
    'buildConfigField "String", "API_KEY", "\\"${apiKey}\\""', 'buildConfigField("boolean", "API_KEY_SET", "true")', 'v_password VARCHAR2(50) := NULL;',
    'std::string password{};', 'if password { "changed" } else { "unchanged" }', 'Password : constant String := Ask;'
  ].join('\n');
  assert.equal(Core.createVault().sanitize(kept).sanitizedText, kept);
  ['password As String '.repeat(20000), 'password : constant String '.repeat(20000), 'password VARCHAR2('.repeat(20000), 'password{"'.repeat(25000),
    'buildConfigField "String", "'.repeat(15000), 'buildConfigField "String", "API_KEY", "\\"'.repeat(10000)].forEach(function (text) {
    var started = cpuMs();
    Core.createVault().sanitize(text);
    assert.ok(cpuMs() - started < 2000, text.slice(0, 20) + ' took ' + Math.round(cpuMs() - started) + ' ms');
  });
});

test('passwords in unattended-install and HAProxy files are redacted and restored; switches, hashes and other values stay as today (#222)', function () {
  // V stands for the made-up password
  [
    '<AdministratorPassword>\n  <Value>V</Value>\n  <PlainText>true</PlainText>\n</AdministratorPassword>', '<Password><Value>V</Value><PlainText>true</PlainText></Password>',
    '<Password>\r\n<PlainText>true</PlainText>\r\n<Value>V</Value>', 'rootpw V', 'rootpw --plaintext V', 'rootpw "V"', 'sshpw --username=install V --plaintext',
    'd-i passwd/root-password password V', 'd-i passwd/user-password-again password V\r\n', 'echo "mysql-server mysql-server/root_password password V" | debconf-set-selections',
    'chpasswd:\n  expire: false\n  list: |\n    root:V\n\n    eve:RANDOM\nhostname: web', '#cloud-config\nchpasswd:\n  list:\n    - "root:V"\n',
    'listen stats\n    stats auth admin:V', 'userlist ops\n  user admin insecure-password V groups g1'
  ].forEach(function (sample) {
    var secret = sample.replace(/\bV\b/, 'Abcd3fgh!' + 'Jklm92');
    var vault = Core.createVault();
    var res = vault.sanitize(secret);
    assert.match(res.sanitizedText, /<(?:ENV_SECRET|CLI_PASSWORD)_1>/);
    assert.equal(res.sanitizedText.replace(/<(?:ENV_SECRET|CLI_PASSWORD)_1>/, 'V'), sample);
    assert.equal(vault.restore(res.sanitizedText).restoredText, secret);
  });
  var hash = '$6$abcdefgh$' + 'aB3/'.repeat(21) + 'xY';
  assert.equal(Core.createVault().sanitize('rootpw --iscrypted ' + hash + '\nchpasswd:\n  list: |\n    root:' + hash + '\n').sanitizedText,
    'rootpw --iscrypted <ENV_SECRET_1>\nchpasswd:\n  list: |\n    root:<ENV_SECRET_1>\n');
  var kept = [
    'rootpw --lock', 'rootpw --iscrypted --lock', 'rootpw $ROOT_PW', 'the rootpw line sets it', '<ComputerName><Value>web-server-12</Value></ComputerName>',
    '<Password><Value>*SENSITIVE*DATA*DELETED*</Value></Password>', '<Password><Value></Value></Password>', 'd-i passwd/root-login boolean true',
    'd-i passwd/root-password password', 'stats auth admin:${STATS_PW}', 'chpasswd:', '  list: |', '    eve:R', 'ports:', '  - "web:8080"'
  ].join('\n');
  assert.equal(Core.createVault().sanitize(kept).sanitizedText, kept);
  ['<Password> '.repeat(25000), 'chpasswd:\n  '.repeat(20000), 'chpasswd:\n' + '  a:'.repeat(60000), 'chpasswd:' + '\n  \n'.repeat(60000), 'rootpw --plaintext '.repeat(15000),
    'd-i passwd/password password '.repeat(10000), ' '.repeat(300000)].forEach(function (text) {
    var started = cpuMs();
    Core.createVault().sanitize(text);
    assert.ok(cpuMs() - started < 2000, text.slice(0, 20) + ' took ' + Math.round(cpuMs() - started) + ' ms');
  });
});

test('secrets given as a fallback, a default or after other operators are redacted and restored; code and prose stay (#165)', function () {
  // V stands for the made-up password
  [
    'const apiKey = process.env.API_KEY || "V"', "password: process.env.DB_PASSWORD ?? 'V'", 'API_KEY = os.getenv("K") or "V"', 'password = env("X") ?: "V"',
    'const k = process.env["API_KEY"] || "V";', 'k = os.environ.get("API_KEY") or "V"', 'connect(process.env.DB_PASSWORD || "V")',
    'DB_PASSWORD: ${DB_PASSWORD:-V}', 'DB_PASSWORD="${DB_PASSWORD:-V}"', 'password: ${DB_PASS:V}', 'password: ${A:-${B:-V}}',
    ': ${PGPASSWORD:=V}', '  password => "V"', "  password => 'V', # db", '"password" -> "V"', 'mapOf("user" to "x", "password" to "V")',
    'password <- "V"', 'password: SecretStr = SecretStr("V")', 'password = SecretStr("V")', 'password = ("V")', 'key.secret := []byte("V")',
    'password = "V" if x else y'
  ].forEach(function (line) {
    var secret = line.replace('V', 'Tr0ub4dor-Horse81');
    var vault = Core.createVault();
    var res = vault.sanitize(secret);
    assert.equal(res.sanitizedText, line.replace('V', '<ENV_SECRET_1>'));
    assert.equal(vault.restore(res.sanitizedText).restoredText, secret);
  });
  [
    'DB_PASSWORD: ${DB_PASSWORD}', '${DB_PASSWORD:?missing}', '${DB_PASSWORD:?missing password}', '${DB_PASSWORD:+is-set-now}', 'echo ${TOKEN:0:12345}',
    'process.env.API_KEY || ""', 'items.map(password => "Zk9vQ2mX7")', "'password' => 'required|min:8'", 'errors.password || "Password is required"',
    'password: form.password || "Password is required"',
    'password = input("Enter password: ")', 'password = getpass("DB password")', 'password = config.get("db.password")',
    'Enter the password or "passphrase-2" here', 'case "password" -> "hidden1";', "SELECT 'pw: ' || password || ' for user'",
    'rename "password" to "passphrase1"', 'token = a || b', 'password: ${{ secrets.DB_PASSWORD }}', 'password = process.env.A || process.env.B',
    'password: ${DB_PASSWORD:-${OTHER}}', 'const f = password => "Zk9vQ2mX7";', 'password = os.getenv("DB_PASSWORD_NAME")',
    '[ -n "$TOKEN" ] || echo "no token 1"'
  ].forEach(function (line) {
    assert.equal(Core.createVault().sanitize(line).sanitizedText, line);
  });
  ['process.env.API_KEY || ', 'password = a || ', '${DB_PASSWORD:-', 'password => ', '"password" to ', 'password <- ', 'password = (', 'password: a.b(', 'password: ${A:-',
    '${', 'password: str = SecretStr("'].forEach(function (word) {
    var started = cpuMs();
    Core.createVault().sanitize(word.repeat(Math.floor(300000 / word.length)));
    assert.ok(cpuMs() - started < 2000, word + ' took ' + Math.round(cpuMs() - started) + ' ms');
  });
});

test('300 KB of padding, or a dotted run of secret words before an operator, sanitizes in linear time (#166)', function () {
  var padding = ' '.repeat(300000);
  [padding + 'x', '\t'.repeat(300000) + 'x', 'password' + padding, 'password:' + padding, 'Authorization: ' + padding + 'x', 'password is' + padding + 'x',
    'pwd.'.repeat(75000) + ': x', 'pwd-'.repeat(75000) + '=x', 'password_'.repeat(33000) + ': "'].forEach(function (text) {
    var started = cpuMs();
    assert.equal(Core.createVault().sanitize(text).sanitizedText, text);
    assert.ok(cpuMs() - started < 2000, JSON.stringify(text.slice(0, 16)) + ' took ' + Math.round(cpuMs() - started) + ' ms');
  });
});

test('a 300 KB unbroken line sanitizes in linear time and comes back unchanged (#47)', function () {
  ['data:image/png;base64,' + 'iVBORw0KGgo'.repeat(27000), '<password ' + 'x'.repeat(300000)].forEach(function (text) {
    var started = cpuMs();
    assert.equal(Core.createVault().sanitize(text).sanitizedText, text);
    assert.ok(cpuMs() - started < 2000, 'took ' + Math.round(cpuMs() - started) + ' ms');
  });
});

test('long runs of address, URL and key characters sanitize in linear time (#52)', function () {
  var path = '';
  for (var i = 0; i < 9000; i++) path += 'L' + ((i * 7) % 500) + '.25,' + ((i * 13) % 500) + '.5 ';
  var svg = '<svg xmlns="http://www.w3.org/2000/svg"><path fill="#123" d="' + path + '"/></svg>';
  var unchanged = ['.i{background:url("data:image/svg+xml,' + encodeURIComponent(svg) + '")}', 'x.'.repeat(150000), 'pwd.'.repeat(75000), '//h/:_auth/'.repeat(27000)];
  unchanged.concat('https://u:pw1234@h"'.repeat(16000)).forEach(function (text, index) {
    var started = cpuMs();
    var result = Core.createVault().sanitize(text);
    assert.ok(cpuMs() - started < 2000, 'input ' + index + ' took ' + Math.round(cpuMs() - started) + ' ms');
    if (index < unchanged.length) assert.equal(result.sanitizedText, text);
    else assert.equal(result.countsByCategory.URL_PASSWORD, 16000);
  });
});

test('look-alikes of provider tokens stay untouched (#18)', function () {
  var text = [
    'id 123e4567-e89b-12d3-a456-426614174000',
    'commit 4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'from huggingface_hub import hf_hub_download; key-value store; glpat-short; r8_tiny',
    'TASK' + '0123456789abcdef0123456789abcdef',
    'time 12:34:56, port 8080:AAA, Mr.Smith.Jones',
    // the short prefixes of #184 inside ordinary names
    're_compile_pattern, re_validate_every_registered_component, fc-list, fc-cache-refresh-all-the-fonts-of-this-user, pul-request, sk_buff_head_init',
    'sk.eyJ, EAAA, EAACH, ops_dashboard, hvs.listen, ya29.short, 1//0, 1//08, glc_context_create_with_shared_resource_handle, patch1234567890.abc',
    'nvapi-get-physical-gpu-from-display-handle-by-name-index, tvly-search-results-with-raw-content-only, 1/2/3:45, q=8Q~short, rubygems_version_requirement'
  ].join('\n');
  var res = Core.createVault().sanitize(text, { redactEmails: false });
  assert.equal(res.sanitizedText, text);
});

test('vault mappings survive an export and import into a new vault (#16)', function () {
  var first = Core.createVault();
  var sanitized = first.sanitize('a ' + F.OPENAI_KEY + ' b ' + F.GITHUB_PAT).sanitizedText;
  var saved = JSON.parse(JSON.stringify(first.exportMappings()));
  assert.deepEqual(saved.map(function (m) { return m.placeholder; }), ['<OPENAI_KEY_1>', '<GITHUB_TOKEN_1>']);

  var second = Core.createVault();
  assert.equal(second.importMappings(saved), 2);
  assert.equal(second.restore(sanitized).restoredText, 'a ' + F.OPENAI_KEY + ' b ' + F.GITHUB_PAT);
  assert.equal(second.entries()[0].severity, 'CRITICAL');
  // numbering goes on after the imported placeholders, and a known secret keeps its placeholder
  assert.equal(second.sanitize(F.OPENAI_KEY + ' ' + F.OPENAI_KEY.replace('abcdefghij', 'zyxwvutsrq')).sanitizedText, '<OPENAI_KEY_1> <OPENAI_KEY_2>');
  assert.equal(second.importMappings(saved), 0);
});

test('vault import skips malformed or clashing mappings (#16)', function () {
  var vault = Core.createVault();
  assert.equal(vault.importMappings(null), 0);
  assert.equal(vault.importMappings([
    null,
    { placeholder: 'OPENAI_KEY_1', category: 'OPENAI_KEY', secret: 'x' },
    { placeholder: '<OPENAI_KEY_0>', category: 'OPENAI_KEY', secret: 'x' },
    { placeholder: '<OPENAI_KEY_1>', category: 'GITHUB_TOKEN', secret: 'x' },
    { placeholder: '<OPENAI_KEY_1>', category: 'OPENAI_KEY', secret: '' },
    { placeholder: '<OPENAI_KEY_1>', category: 'OPENAI_KEY', secret: 42 },
    { placeholder: '<FUTURE_KIND_7>', category: 'FUTURE_KIND', secret: 'abc' },
    { placeholder: '<FUTURE_KIND_8>', category: 'FUTURE_KIND', secret: 'abc' }
  ]), 1);
  assert.deepEqual(vault.entries().map(function (e) { return [e.placeholder, e.severity]; }), [['<FUTURE_KIND_7>', 'HIGH']]);
});

test.describe('entropy detection of keys with no known prefix (#24)', function () {
  var C = require('./helpers/entropy-corpus');

  test('the corpus: at least 90 % of provider-less fakes redacted, no look-alike touched, every value restored', function () {
    assert.ok(C.SECRETS.length >= 20 && C.LOOKALIKES.length >= 20);
    var caught = 0;
    C.SECRETS.forEach(function (e) {
      var vault = Core.createVault();
      var res = vault.sanitize(e.line);
      if (res.sanitizedText.indexOf(e.secret) === -1) caught += 1;
      assert.equal(vault.restore(res.sanitizedText).restoredText, e.line);
    });
    assert.ok(caught >= Math.ceil(C.SECRETS.length * 0.9), 'recall ' + caught + '/' + C.SECRETS.length);
    C.LOOKALIKES.forEach(function (line) {
      assert.equal(Core.createVault().sanitize(line).sanitizedText, line);
    });
  });

  test('a quoted key keeps its quotes, a header or assignment its name, and the setting turns it off', function () {
    var key = C.SECRETS[4].secret;
    var vault = Core.createVault();
    var res = vault.sanitize('a\nnew Client("' + key + '")\nX-Partner-Access: Token ' + key.slice(0, 30) + '\npassphrase = "violet anchor"');
    assert.equal(res.sanitizedText, 'a\nnew Client("<ENV_SECRET_2>")\nX-Partner-Access: Token <ENV_SECRET_3>\npassphrase = "<ENV_SECRET_1>"');
    var off = Core.createVault().sanitize('new Client("' + key + '")', { entropyDetection: false });
    assert.equal(off.changed, false);
  });

  test('hex needs a credential word next to it; identifiers, vowel-less runs and short hinted hex are judged on their own', function () {
    function kept(line) {
      assert.equal(Core.createVault().sanitize(line).changed, false, line);
    }
    function redacted(line) {
      assert.equal(Core.createVault().sanitize(line).changed, true, line);
    }
    kept('{"etag": "9b28326908ca7075d674ec8380774676"}');
    kept('{"auth": "9b28326908ca7075d674ec83"}');
    redacted('{"auth": "9b28326908ca7075d674ec8380774676"}');
    kept('x = "useQueryClientProvider3Hook"');
    kept('x = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"');
    redacted('x = "x9k2m4n8p3q7r5s6t1v0w8z2"');
    redacted('x = "Q7RT9KXP2WVM4ZNB8HJC6LFD"');
    kept('x = "aaaaaaaaaaaaaaaaaaaaaa1b"');
    kept('"lightningcss-win32-arm64-msvc": "1.33.0",');
  });

  test('.pasteshield.json "entropy" is read as a boolean', function () {
    assert.equal(Core.parsePolicyConfig('{"entropy": false}').entropy, false);
    assert.equal(Core.parsePolicyConfig('{"entropy": "no"}').entropy, undefined);
    assert.equal(Core.parsePolicyConfig('[]').entropy, undefined);
  });
});

test.describe('personal data (#90)', function () {
  function clean(text, options) {
    var vault = Core.createVault();
    var res = vault.sanitize(text, Object.assign({ redactEmails: false, entropyDetection: false }, options));
    assert.equal(vault.restore(res.sanitizedText).restoredText, text, 'restores');
    res.entries = vault.entries();
    return res;
  }

  test('masks test card numbers of every issuer, bare or grouped, and keeps an expiry or CVC after them', function () {
    var cards = ['4222000000006', '4111111111111111', '4111000000000000001', '5555555555554444', '2223000000000007',
      '378282246310005', '6011111111111117', '6500000000000002', '6440000000000005', '6200000000000000000',
      '3530000000000003', '38000000000006', '39000000000005', '30000000000004', '36000000000008'];
    cards.forEach(function (card) {
      assert.equal(clean('card ' + card + '.', {}).sanitizedText, 'card <CARD_NUMBER_1>.', card);
    });
    var res = clean('pay 4111 1111 1111 1111 12 28 or 3782-822463-10005, cvc 123', {});
    assert.equal(res.sanitizedText, 'pay <CARD_NUMBER_1> 12 28 or <CARD_NUMBER_2>, cvc 123');
    assert.equal(res.entries.find(function (r) { return r.category === 'CARD_NUMBER'; }).severity, 'HIGH');
  });

  test('leaves Luhn-invalid numbers, unknown issuers, wrong lengths, mixed separators, ids and timestamps', function () {
    var keep = ['4111111111111112', '1234000000000006', '411100000000001', '5555000000000000008', '3700000000000007',
      '601100000000001', '3600000000004', '4111 1111-1111 1111', 'order_4111111111111111', '4111111111111111x',
      'v1.4111111111111111', 'ts 1734450000000 and 17344500000001', '2026-12-17 13:03:00', '4111111111111111.5'];
    keep.forEach(function (text) {
      assert.equal(clean(text, {}).sanitizedText, text, text);
    });
  });

  test('masks valid IBANs, compact or in print groups, and leaves bad checksums, lengths and words', function () {
    var res = clean('to DE89370400440532013000 or GB82 WEST 1234 5698 7654 32 (FR1420041010050500013M02606)', {});
    assert.equal(res.sanitizedText, 'to <IBAN_1> or <IBAN_2> (<IBAN_3>)');
    ['DE89370400440532013001', 'DE8937040044053201300', 'XX89370400440532013000', 'ID DE89370400440532013000X', 'ABDE89370400440532013000']
      .forEach(function (text) { assert.equal(clean(text, {}).sanitizedText, text, text); });
  });

  test('masks US Social Security numbers and leaves numbers the SSA never issues', function () {
    assert.equal(clean('SSN 078-05-1120.', {}).sanitizedText, 'SSN <SSN_1>.');
    ['000-12-3456', '666-12-3456', '912-12-3456', '123-00-4567', '123-45-0000', 'x123-45-6789', '123-45-6789-1']
      .forEach(function (text) { assert.equal(clean(text, {}).sanitizedText, text, text); });
  });

  test('masks cards, IBANs and SSNs in CSV fields followed by a comma (#96)', function () {
    var csv = 'name,card,exp,cvc,ssn\nJane Doe,4111111111111111,12/26,123,123-45-6789\nJohn Roe,5555555555554444,01/27,456,219-09-9999';
    var res = clean(csv, {});
    assert.equal(res.sanitizedText, 'name,card,exp,cvc,ssn\nJane Doe,<CARD_NUMBER_1>,12/26,123,<SSN_1>\nJohn Roe,<CARD_NUMBER_2>,01/27,456,<SSN_2>');
    assert.equal(clean('ssn,123-45-6789,dob', {}).sanitizedText, 'ssn,<SSN_1>,dob');
    assert.equal(clean('iban,DE89370400440532013000,EUR', {}).sanitizedText, 'iban,<IBAN_1>,EUR');
    assert.equal(clean('card,4111 1111 1111 1111,x', {}).sanitizedText, 'card,<CARD_NUMBER_1>,x');
    ['total 1,234,567 and 12,345,678,901,234,567', 'v1.2.17,4111111111111111.5,x', '4111111111111111-1,a']
      .forEach(function (text) { assert.equal(clean(text, {}).sanitizedText, text, text); });
  });

  test('can be turned off', function () {
    var text = '4111111111111111 DE89370400440532013000 078-05-1120';
    assert.equal(clean(text, { redactPersonalData: false }).sanitizedText, text);
  });

  test('phone numbers stay unless asked for, then international and US numbers are masked', function () {
    var text = 'call +1 (415) 555-2671, +44 20 7946 0958, +49-30-901820 or (212) 555-0199';
    assert.equal(clean(text, {}).sanitizedText, text);
    var res = clean(text, { redactPhones: true });
    assert.equal(res.sanitizedText, 'call <PHONE_1>, <PHONE_2>, <PHONE_3> or <PHONE_4>');
    assert.equal(res.entries.find(function (r) { return r.category === 'PHONE'; }).severity, 'MEDIUM');
    ['+1 23 45', '+123 4567 8901 2345 6789', 'a+44 20 7946 0958', 'f(212) 555-0199']
      .forEach(function (other) { assert.equal(clean(other, { redactPhones: true }).sanitizedText, other, other); });
  });

  test('a team policy sets both switches', function () {
    var parsed = Core.parsePolicyConfig('{"redactPersonalData": false, "redactPhones": true}');
    assert.equal(parsed.redactPersonalData, false);
    assert.equal(parsed.redactPhones, true);
    assert.equal(Core.parsePolicyConfig('{"redactPhones": "yes"}').redactPhones, undefined);
  });
});

test.describe('leaks by shape of the name or value', function () {
  var P = 'Tr0ub4dor-Horse88';
  // each text hides `secret` and nothing else, and restores to itself
  function masks(rows) {
    rows.forEach(function (row) {
      var vault = Core.createVault();
      var res = vault.sanitize(row[0]);
      assert.equal(res.sanitizedText, row[0].split(row[1]).join(res.placeholdersUsed[0]), row[0]);
      assert.equal(res.placeholdersUsed.length, 1, row[0]);
      assert.equal(vault.restore(res.sanitizedText).restoredText, row[0]);
      var lines = row[0].split(/\r?\n/);
      var scan = Core.createVault();
      var blocks = scan.findKeyBlocks(lines);
      var found = lines.filter(function (line, i) { var r = scan.scanLine(line, i, blocks, {}); return r && r.totalRedactions === 1; });
      assert.equal(found.length, 1, 'a line-by-line scan sees it too: ' + row[0]);
    });
  }
  function keeps(rows) {
    rows.forEach(function (text) { assert.equal(Core.createVault().sanitize(text).sanitizedText, text, text); });
  }
  function withP(texts) { return texts.map(function (text) { return [text.replace('%P', P), P]; }); }

  test('masks a password given to a hash, check or sign-up call, and a Twilio auth token (#216)', function () {
    masks(withP([
      'bcrypt.hash("%P", 10)', 'await bcrypt.hashSync(\'%P\', salt)', 'bcrypt.compare("%P", user.hash)', 'bcryptjs.compareSync("%P", h)', 'argon2.hash("%P")', 'argon2.verify(stored, "%P")',
      'crypto.scryptSync("%P", salt, 32)', 'crypto.pbkdf2Sync("%P", salt, 1000, 64, "sha512")', 'hashlib.pbkdf2_hmac("sha256", b"%P", salt, 1000)', 'pbkdf2_sha256.hash("%P")',
      'Hash::make(\'%P\')', 'Hash::check(\'%P\', $user->hash)', 'password_hash(\'%P\', PASSWORD_DEFAULT)', 'password_verify(\'%P\', $hash)', 'bcrypt.hashpw(b"%P", bcrypt.gensalt())',
      'bcrypt.checkpw("%P".encode("utf-8"), h)', 'generate_password_hash("%P")', 'check_password_hash(user.hash, "%P")', 'passwordEncoder.encode("%P")', 'new BCryptPasswordEncoder().encode("%P")',
      'BCrypt.hashpw("%P", BCrypt.gensalt())', 'BCrypt::Password.create("%P")', 'bcrypt.GenerateFromPassword([]byte("%P"), 10)', 'bcrypt.CompareHashAndPassword(h, []byte("%P"))',
      'User.objects.create_user("ann", "ann", "%P")', 'User.objects.create_superuser("root", None, "%P")'
    ]));
    var sid = 'AC' + '0a1b2c3d'.repeat(4);
    var token = '9f8e7d6c5b4a3021'.repeat(2);
    masks([['twilio("' + sid + '", "' + token + '")', token], ['Client(\'' + sid + '\',\n  \'' + token + '\')', token]]);
    keeps([
      'bcrypt.hash(password, 10)', 'bcrypt.compare(req.body.password, user.hash)', "crypto.createHash('sha256')", 'argon2.hash(pw)', "Client('localhost', 'default')",
      'password_hash($password, PASSWORD_DEFAULT)', 'hashlib.pbkdf2_hmac("sha256", pw, salt, 1000)', 'create_user("ann", "build-2")', 'create_user("ann", "ann", "viewer")',
      'check_password_hash(user.hash, form.password.data)', 'twilio("' + sid + '", authToken)', 'pair("' + token + '", "' + token + '")'
    ]);
  });

  test('masks the value of a long flag that ends in a secret word, also in a JSON array (#214)', function () {
    masks(withP([
      'aws rds create-db-instance --master-user-password %P --engine mysql', 'az vm create --admin-password "%P"', 'x --db-password %P', "x --root-password '%P'", 'x --new-password %P',
      'x --bind-password %P', 'x --registry-password %P', 'x --db_passwd %P', 'x --key-passphrase %P', '["az","vm","create","--admin-password","%P"]', "['x', '--keystore-password', '%P']"
    ]));
    var K = 'q7Rz2mXv9KpL4tWb8NcY3sHd6JfG1aEu5TgM0oPi';
    masks(['--access-token %K', '--api-token %K', '--bot-token %K', '--personal-access-token "%K"', '--app-secret %K', '--jwt-secret %K', '--webhook-secret %K', '--private-key %K', '--secret %K',
      '--stripe-api-key %K', '["--app-secret", "%K"]'].map(function (flag) { return ['tool deploy ' + flag.replace('%K', K), K]; }));
    keeps([
      'x --password-file /run/pw', 'x --token-file path', 'x --access-token-ttl 3600', 'docker run --secret id=aws', 'docker build --secret id=npmrc,src=/home/ann/.npmrc2', 'x --secret my-secret-name',
      'ssh --private-key ~/.ssh/id_rsa', 'x --private-key /etc/ssl/private/server2.key', 'x --admin-password "$PW"', 'x --admin-password --force', 'x --admin-password <password>',
      'psql --no-password shop2', 'x --reset-password ann-2', 'run.py --max-token 4096', 'run.py --eos-token </s> --pad-token <pad>', 'run.py --bos-token <|begin_of_text|>',
      'x --jwt-secret projects/shop/secrets/jwt-2/versions/3', 'x --tls-secret 123e4567-e89b-12d3-a456-426614174000', '["x", "--app-secret", "my-secret-name"]', 'x --client-secret <your-secret>'
    ]);
  });

  test('masks a key, token or password that a chat sentence gives away (#213)', function () {
    var K = 'q7Rz2mXv9KpL4tWb8NcY3sHd6JfG1aEu5TgM0oPi';
    masks([
      'my openai key is %K', 'our stripe key is %K.', 'the key is "%K"', 'the token is %K', 'the access token is %K', 'my github token is `%K`', 'bearer token is %K', 'the client secret is %K',
      'the webhook secret is %K', 'secret is %K', 'use api key %K for this', 'here is the token %K', 'the api key %K does not work', 'the token %K expired yesterday', 'I rotated the signing key to %K',
      'the key for the billing api is %K', 'the token should be %K'
    ].map(function (text) { return [text.replace('%K', K), K]; }));
    masks([['our s3 secret is q7Rz2mXv9KpL/tWb8NcY3sHd6J/fG1aEu5TgM0oP', 'q7Rz2mXv9KpL/tWb8NcY3sHd6J/fG1aEu5TgM0oP']]);
    masks(withP([
      'I set the password to %P', 'changed the password to %P.', 'reset my db password to "%P"', 'changed the password for bob to %P', 'password %P does not work', 'the password %P expired',
      'password "%P" is rejected', 'log in as admin with %P', 'sign in to the portal with %P', 'my pass is %P'
    ]));
    keeps([
      'the token is expired', 'the key is wrong', 'the api key is stored in AWS_KEY', 'my token is invalid since 2024-01-01', 'the openai key is missing', 'password is required',
      'the key is 123e4567-e89b-12d3-a456-426614174000', 'the key is customer-profile-settings-v2', 'the token is user.session.accessToken', 'use the key shift+alt+cmd+k2 for this',
      'changed the password to something else', 'set the password to null', 'password reset does not work', 'password field2 is hidden', 'log in as admin with your password', 'log in to github with oauth2',
      'sign in as ann with two-factor', 'the key is 2024-01-01T10:00:00.000', 'the boarding pass is printed-2', 'gpg: using RSA key 4AEE18F83AFDEB23' + '4AEE18F83AFDEB23' + 'B5690EEE', 'the key is config/credentials/production2'
    ]);
  });

  test('custom rules that Pro would run are named whatever their shape (#215)', function () {
    var rules = { companyDomains: ['a.example'], customPatterns: [null, {}, { category: 'B', pattern: 'b' }, 'C::c'] };
    assert.deepEqual(Core.rulesNeedingPro(rules, false), ['a.example', 'custom rule', 'custom rule', 'B', 'C'].map(function (name) { return name + ': needs PasteShield Pro'; }));
    assert.deepEqual(Core.rulesNeedingPro(rules, true), []);
  });

  test('terminal colour codes do not hide a secret, and stay where they were (#200)', function () {
    var E = '\x1b';
    masks(withP([
      E + '[32mDB_PASSWORD' + E + '[0m=' + E + '[33m%P' + E + '[0m', E + '[36m"password"' + E + '[39m: ' + E + '[32m"%P"' + E + '[39m', E + '[31m-DB_PASSWORD=%P' + E + '[m', '^[[31m-DB_PASSWORD=%P^[[0m',
      '\\u001b[32mpassword: %P\\u001b[0m', '\\033[32mpassword=%P\\033[0m', '[32mDB_PASSWORD[0m=[33m%P[0m', E + '[1mPassword:' + E + '[22m %P', E + '(B' + E + '[mpassword=%P' + E + '[K',
      E + '[35m.env' + E + '[36m:' + E + '[32m3' + E + '[36m:' + E + '[mDB_' + E + '[1;31mPASSWORD' + E + '[m=%P'
    ]));
    keeps(['rate(http_requests[5m])', 'a[32] = b', E + '[32mok' + E + '[0m done', E + '[32mDB_PASSWORD' + E + '[0m=$DB_PASS']);
    var split = 'DB_PASSWORD=Tr0ub4dor' + E + '[1;31m-Horse88' + E + '[0m and ' + E + '[32mops@acme.dev' + E + '[0m';
    var vault = Core.createVault();
    var res = vault.sanitize(split, { redactEmails: true });
    assert.equal(res.sanitizedText, 'DB_PASSWORD=<ENV_SECRET_1>' + E + '[0m and ' + E + '[32m<EMAIL_1>' + E + '[0m');
    assert.deepEqual(res.countsByCategory, { ENV_SECRET: 1, EMAIL: 1 });
    assert.equal(vault.restore(res.sanitizedText).restoredText, split);
    assert.equal(Core.createVault().sanitize(E + '[32mJane Roe' + E + '[0m', { namesToMask: ['Jane Roe', 'B Two', 'C Three', 'D Four', 'E Five', 'F Six'] }).placeholdersUsed[0], '<NAME_1>');
  });

  test('a Pro rule reads through colour codes too (#200)', async function () {
    var vault = await proVault();
    var res = vault.sanitize('\x1b[32mPROJ-\x1b[1m1234\x1b[0m', { customPatterns: [{ name: 'TICKET', pattern: 'PROJ-\\d+' }] });
    assert.equal(res.sanitizedText, '\x1b[32m<TICKET_1>\x1b[0m');
  });

  test('labels in other languages, and an English name before a full-width colon (#201)', function () {
    masks(withP([
      '密钥：%P', '密匙: %P', 'API密钥：%P', 'API 密钥: %P', '访问密钥：%P', '私钥：%P', '密鑰：%P', '访问令牌: %P', '權杖：%P', '授权码：%P', 'SecretKey：%P', 'AccessKeySecret：%P', 'Password：%P',
      'Passwort: %P', 'Kennwort: %P', 'Contraseña: %P', 'Contrasen\u0303a: %P', 'Mot de passe : %P', 'Mot de passe\u00a0: %P', 'Senha: %P', 'パスワード：%P', 'パスワードは %P', '비밀번호: %P', 'Пароль: %P',
      '**密钥：** %P', '**Passwort:** %P', '**Contraseña**: %P', '**Пароль:** `%P`', '"密钥": "%P"', 'Das Passwort ist %P', 'Пароль:\n%P', '| 用户 | 密钥 |\n|---|---|\n| a | %P |', '| User | Passwort |\n|---|---|\n| a | %P |'
    ]));
    masks([['令牌：aB3$xY7z', 'aB3$xY7z']]);
    keeps([
      '密钥：请联系管理员', '令牌：已过期', '密钥长度：256', '令牌：JWT/RS256', '密钥：RSA-2048', '密钥：AES-256-GCM', '密钥：${API_KEY}', 'Token：required', 'Passwort: erforderlich', 'Contraseña: obligatoria', 'Mot de passe : obligatoire',
      'Mot de passe oublié ?', 'Senha: mínimo 8 caracteres', 'Пароль: обязательно', '비밀번호: 필수', 'パスワード：必須'
    ]);
  });

  test('a value on the line after its name (#202)', function () {
    masks(withP([
      'Username\nadmin\nPassword\n%P', 'Password\r\n%P\r\n', '### Password\n\n%P\n', '- Password\n  %P', '**Password**\n%P', '密码\n%P',
      'const password =\n  "%P";', 'const password =\r\n  "%P";', 'password = (\n    "%P"\n)', 'password = \\\n    "%P"', '"password":\n    "%P"', "const apiKey: string =\n  '%P';",
      'docker login -u a --password \\\n  %P', 'docker login -u a --password \\\r\n  %P reg.example.com', 'curl -u \\\n admin:%P https://example.com', 'mysqldump --password `\n  %P'
    ]));
    var key = 'k7Qm2vR9tLpZ4wNx8cBd3sHf';
    masks([['Client secret\n' + key, key], ['API Key\n' + key.slice(0, 16), key.slice(0, 16)]]);
    var joined = Core.createVault().sanitize('password = (\n  "Tr0ub4dor"\n  "-Horse88"\n)');
    assert.equal(joined.sanitizedText, 'password = (\n  "<ENV_SECRET_1>"\n  "<ENV_SECRET_2>"\n)');
    keeps([
      'Password\nForgot your password?', '### Password\nMust be at least 12 characters', 'const password =\n  getPassword();', 'Password\nConfirm password', 'API Key\nOAuth2Client', 'Password\nOAuth2Client', 'API Key\nHttp2Server', 'Password\nHttp2Server', 'Token\nv1.2.3-beta4',
      'const password =\n  "Password is required";', 'password:\n  "min_length": 12', 'docker login --password \\\n  $PASS'
    ]);
  });

  test('the answer to a prompt with a default, a note or a target before the colon (#208)', function () {
    masks(withP([
      'Password [none]: %P', 'Password (again): %P', 'Password for user admin: %P', "Password for 'https://me.example': %P", 'Password for user "admin": %P', '[sudo] password for ana: %P',
      "Enter passphrase for key '/home/ana/.ssh/id_ed25519': %P", 'New password (min 8 characters) for ana: %P', '密码 (again): %P', '? Password %P', '? Password: %P', '✔ Password · %P'
    ]));
    var key = 'k7Qm2vR9tLpZ4wNx8cBd3sHf';
    masks(['AWS Secret Access Key [None]: %', 'AWS Secret Access Key [****************abcd]: %', 'AWS Session Token [None]: %', '? Enter your API key %', '? What is your API key? %'].map(function (text) {
      return [text.replace('%', key), key];
    }).concat([['Password for user admin: Winter2Snow', 'Winter2Snow']])); // a password may look like a name
    assert.equal(Core.createVault().sanitize('Password for ana@corp.example: Winter2026pwX').sanitizedText, 'Password for <EMAIL_1>: <ENV_SECRET_1>');
    keeps([
      'Password [required]: at least 12 characters', 'Password for user admin: incorrect', '? Password [hidden]', '? Password ********', 'AWS Secret Access Key [None]: ',
      'AWS Secret Access Key [None]:\nDefault region name [None]: us-east-1', '[sudo] password for ana:\nBuild2026Done!', 'Tokens of type: AccessToken2Kind', '? Token name MyToken2026Ab', '? Reset password for user Admin2026X'
    ]);
  });

  test('a private key without its BEGIN or END line (#203)', function () {
    var body = require('node:crypto').createHash('sha512').update('a').digest('base64');
    var rows = 'abcdefghij'.split('').map(function (c) { return 'MII' + require('node:crypto').createHash('sha512').update(c).digest('base64').slice(0, 61); });
    var begin = '-----BEGIN RSA PRIVATE ' + 'KEY-----';
    var end = '-----END RSA PRIVATE ' + 'KEY-----';
    var head = [begin].concat(rows.slice(0, 5)).join('\n');
    var tail = rows.slice(5).concat(body.slice(0, 20), end).join('\n');
    function prefixed(text, prefix) { return text.split('\n').map(function (line, i) { return prefix.replace('#', i + 1) + line; }).join('\n'); }
    function hides(text, left) {
      var vault = Core.createVault();
      var res = vault.sanitize(text);
      assert.equal(res.sanitizedText, left);
      assert.equal(vault.restore(res.sanitizedText).restoredText, text);
      var scan = Core.createVault();
      var lines = text.split(/\r?\n/);
      var blocks = scan.findKeyBlocks(lines);
      assert.equal(lines.filter(function (line, i) { return scan.scanLine(line, i, blocks, {}); }).filter(function (line, i) { return /MII/.test(line) && !blocks.covered[i]; }).length, 0);
    }
    var K = '<PRIVATE_KEY_BLOCK_1>';
    hides(head + '\nthe rest of the log', K + '\nthe rest of the log');
    hides(head + '...\nnext', K + '...\nnext');
    hides(head + '\n' + rows[5].slice(0, 20), K);
    hides(head + '\n' + rows[5].slice(0, 16) + '... [cut]', K + '... [cut]');
    hides(head + '\nQxZ=', K);
    ['ok', 'Finished', 'finished2go'].forEach(function (word) { hides(head + '\n' + word, K + '\n' + word); });
    hides([begin, rows[0].slice(0, 32), rows[1].slice(0, 32)].join('\n'), K);
    hides('first line\n' + tail + '\nlast line', 'first line\n' + K + '\nlast line');
    hides('cut: ' + rows[4].slice(20) + '\n' + tail, 'cut: ' + K);
    hides(prefixed(head, '     #→'), '     1→' + K);
    hides(prefixed(tail, '     #→'), '     1→' + K);
    hides(prefixed(head, '2026-12-31T10:00:00.123Z '), '2026-12-31T10:00:00.123Z ' + K);
    hides('"private_key": "' + head.replace(/\n/g, '\\n'), '"private_key": "' + K);
    hides(tail.replace(/\n/g, '\\n') + '\\n"', K + '\\n"');
    hides('key = "' + head.replace(/\n/g, '\\n" +\n  "') + '\\n" +', 'key = "' + K + '\\n" +');
    hides(begin + '\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00AA\n\n' + rows[0], K);
    hides('KEY=' + begin + ' ' + rows[0] + rows[1], 'KEY=' + K);
    keeps([
      'Look for ' + begin + ' in the file.\nThen run the build', 'grep -r "' + begin + '" .\nsrc/config/privateKeyLoader.ts', begin, 'use ' + end + ' as the last line', begin + '\nshort', 'a line\n' + end,
      "if (t.includes('" + begin + "')) {\n  return parsePrivateKeyFromPem(t);\n}"
    ]);
    [/RSA PRIVATE KEY/, /RSA PRIVATE KEY/].forEach(function (re, i) {
      var other = head.replace(re, ['CERTIFICATE', 'PUBLIC KEY'][i]);
      assert.equal(Core.createVault().sanitize(other).countsByCategory.PRIVATE_KEY_BLOCK, undefined);
    });
  });

  test('a wallet seed phrase and a wallet key where one is expected (#204)', function () {
    var words = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
    var hex = '0x' + require('node:crypto').createHash('sha256').update('wallet').digest('hex');
    masks([
      'MNEMONIC="%W"', 'MNEMONIC=%W', 'mnemonic: "%W"', 'Seed phrase: %W', 'cast wallet import --mnemonic "%W"', 'Wallet.fromPhrase("%W")', "ethers.Wallet.fromMnemonic('%W')", 'Recovery phrase:\n%W', 'Seed phrase\n%W', '助记词：%W',
      'mnemonicToSeedSync("%W")', 'accounts: { mnemonic: "%W" }', 'seed phrase: %W and the PIN'
    ].map(function (text) { return [text.replace('%W', words), words]; }));
    masks([['MNEMONIC="' + words + ' ' + words + '"', words + ' ' + words]]);
    var numbered = words.split(' ').map(function (word, i) { return (i + 1) + '. ' + word; }).join('\n');
    assert.equal(Core.createVault().sanitize('Seed phrase:\n' + numbered).sanitizedText, 'Seed phrase:\n1. <ENV_SECRET_1>');
    masks([
      'new Wallet("%K")', 'new ethers.Wallet("%K", provider)', 'new ethers.Wallet(\n  "%K"\n)', 'cast send --private-key %K --rpc-url x', 'accounts: ["%K"]', 'accounts: [\n  "%K",\n]', 'accounts: [process.env.KEY, "%K"]',
      'accounts: [ // dev\n  "%K"]', '["--private-key", "%K"]'
    ].map(function (text) { return [text.replace('%K', hex), hex]; }));
    var two = hex.slice(0, -4) + 'beef';
    assert.equal(Core.createVault().sanitize('accounts: ["' + hex + '", "' + two + '"]').sanitizedText, 'accounts: ["<ENV_SECRET_1>", "<ENV_SECRET_2>"]');
    keeps([
      '"transactionHash": "' + hex + '"', 'bytes32 constant ROLE = ' + hex + ';', 'cast tx ' + hex, 'accounts: [process.env.PRIVATE_KEY]', 'accounts: ["' + hex.slice(0, 42) + '"]', '--private-key $PK',
      'seed: this is an ordinary sentence with twelve words that means nothing special here today', 'seed phrase: never share these words with anyone else because they open your wallet', 'mnemonic: legal winner thank year'
    ]);
  });

  test('every value of a Kubernetes Secret, whatever its key (#209)', function () {
    var W = 'Winter2026pwX';
    var B64 = Buffer.from('Wint3r!x').toString('base64');
    var DOCKER = Buffer.from('{"auths":{"r.io":{"auth":"' + 'YWRtaW46' + 'V2ludGVyMjAyNg==' + '"}}}').toString('base64');
    var secret = 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: db\ntype: Opaque\n';
    masks([
      [secret + 'stringData:\n  mysql-root: ' + W, W],
      [secret + 'stringData:\n  mysql-root: "' + W + '" # main\n', W],
      [secret + "stringData:\n  'my root': '" + W + "'\n", W],
      [secret + 'stringData:\n  mysql-root: ' + W + ' # main\n', W],
      [secret + 'stringData:\n  config.yaml: |\n    root: ' + W + '\n', 'root: ' + W],
      [secret + 'stringData:\n  config.yaml: |-  # file\n\n    root: ' + W + '\nimmutable: true', 'root: ' + W],
      [secret + 'data:\n  root: >-\n    ' + B64, B64],
      [secret + 'data:\n  root:\n    ' + B64, B64],
      [secret + 'data:\n  root: !!binary ' + B64, B64],
      [secret + 'data:\r\n  root: ' + B64 + '\r\ntype: Opaque\r\n', B64],
      [secret + 'data: {root: ' + B64 + '}', B64],
      [secret + 'data: {"root": "' + B64 + '"}', B64],
      [secret + 'data:\n  {{- if .Values.on }}\n{{- if .Values.x }}\n# note\n  root: ' + B64, B64],
      ['data:\n  root: ' + B64 + '\nkind: "Secret" # last', B64],
      ['apiVersion: v1\nitems:\n- apiVersion: v1\n  data:\n    root: ' + B64 + '\n  kind: Secret\n  metadata:\n    name: a\n- apiVersion: v1\n  data:\n    root: plain-setting\n  kind: ConfigMap\nkind: List', B64],
      ['items:\n  - kind: ConfigMap\n    data:\n      root: plain-setting\n  - data:\n      root: ' + B64 + '\n    kind: Secret', B64],
      ['kind: ConfigMap\ndata:\n  root: plain-setting\n---\n' + secret + 'data:\n  root: ' + B64 + '\n---\nkind: ConfigMap\ndata:\n  root: plain-setting', B64],
      ['{"kind": "Secret", "metadata": {"name": "db"}, "data": {"root": "' + B64 + '"}}', B64],
      ['{\n  "items": [{\n    "data": {\n      "root": "' + B64 + '"\n    },\n    "kind": "Secret",\n    "type": "Opaque"\n  }, {"kind": "ConfigMap", "data": {"root": "plain-setting"}}]\n}', B64],
      ['{"kind": "Secret", "data": {"root": "' + B64 + '"', B64],
      ['{"kind": "Secret", "data": {"root": "' + B64 + '", "cut": "o', B64],
      ['kubectl.kubernetes.io/last-applied-configuration: |\n  {"data":{"root":"' + B64 + '"},"kind":"Secret","type":"Opaque"}', B64],
      ['"last": "' + JSON.stringify({ data: { root: B64 }, kind: 'Secret' }).replace(/"/g, '\\"') + '"', B64],
      [secret + 'type: kubernetes.io/dockerconfigjson\ndata:\n  .dockerconfigjson: ' + DOCKER, DOCKER],
      ['.dockerconfigjson: ' + DOCKER, DOCKER], ['".dockercfg": "' + DOCKER + '"', DOCKER], ['.dockerconfigjson: >-\n  ' + DOCKER, DOCKER],
      ['kubectl create secret generic db --from-literal=mysql-root=' + W, W],
      ['kubectl -n x create secret generic db \\\n  --from-literal mysql-root=' + W + ' \\\n  --dry-run', W],
      ["kubectl create secret generic db --from-literal='mysql-root=" + W + " a'", W + ' a'],
      ['kubectl create secret generic db --from-literal=mysql-root="' + W + '" -n x', W],
      ['x=$(kubectl create secret generic db --from-literal=root=' + W + ')', W],
      ['secretGenerator:\n- name: db\n  literals:\n  - mysql-root=' + W + '\n  - host=$HOST\nresources:\n- a=b-plain-setting', W],
      ['secretGenerator:\n  - name: db\n    literals:\n      - "mysql-root=' + W + '"', W]
    ]);
    // the short ones too, and what stands around a value that another rule masked
    assert.equal(Core.createVault().sanitize(secret + 'stringData:\n  user: admin\n  "port": "3306"\n').sanitizedText, secret + 'stringData:\n  user: <ENV_SECRET_1>\n  "port": "<ENV_SECRET_2>"\n');
    var mixed = secret + 'stringData:\n  note: ' + F.EMAIL + ' ' + W;
    var vault = Core.createVault();
    var res = vault.sanitize(mixed);
    assert.ok(res.sanitizedText.indexOf(W) < 0 && res.totalRedactions === 2);
    assert.equal(vault.restore(res.sanitizedText).restoredText, mixed);
    var shown = (secret + 'stringData:\n  a.ini: |\n    root = x1\n    [' + W + ']').split('\n').map(function (line, i) { return '     ' + (i + 1) + '→' + line; }).join('\n');
    assert.match(Core.createVault().sanitize(shown).sanitizedText, /8→ {4}<ENV_SECRET_1>\n {5}9→ {4}<ENV_SECRET_2>$/);
    keeps([
      'kind: ConfigMap\ndata:\n  mysql-root: ' + W + '\n  config.yaml: |\n    root: ' + W, '{"kind": "ConfigMap", "data": {"root": "' + B64 + '"}}',
      secret + '  annotations:\n    owner: team-web2\n  labels: {app: web2}', secret + '---\nkind: ConfigMap\ndata:\n  mysql-root: ' + W, 'kind: SecretStore\ndata:\n  mysql-root: ' + W,
      'kind: Pod\nspec:\n  env:\n  - name: A\n    valueFrom:\n      secretKeyRef:\n        name: db\n        key: mysql-root\n', '{"kind": "Secret", "metadata": {"name": "db-main1"}, "type": "Opaque"}',
      secret + 'data:\n  root: {{ .Values.root | b64enc }}\n  other: "{{ .Values.root }}"\n  a: $ROOT\n  b: null\n  c: ""\n  d: <base64 value>\n  e: ENC[AES256_GCM,data:abc]',
      'kubectl create configmap a --from-literal=mysql-root=' + W, 'kubectl create secret generic db --from-literal=root=$ROOT\nkubectl create cm a --from-literal=b=' + W,
      'kubectl create secret generic db; kubectl create cm a --from-literal=b=' + W, 'kubectl create secret generic db --from-file=a=b.txt\nx --from-literal=b=' + W,
      'secretGenerator:\n- name: db\n  files:\n  - tls.key\nconfigMapGenerator:\n- literals:\n  - mysql-root=' + W, '.dockerconfigjson: /var/run/secrets/docker/config', 'the "Secret" kind: Secret, data: none'
    ]);
  });

  test('a password that a command or a call takes by position or by a short flag (#210)', function () {
    var W = 'Winter2026pwX';
    masks([
      'curl --proxy-user admin:%W https://x.co', 'curl --proxy-user=admin:%W https://x.co', 'curl -U admin:%W https://x.co', 'curl -Uadmin:%W https://x.co', 'curl -uadmin:%W https://x.co',
      'xfreerdp /v:pc1 /u:admin /p:%W', 'xfreerdp3 /p:"%W" /v:pc1', 'wfreerdp /v:pc1 /gp:%W', 'rdesktop -u admin -p %W pc1', 'evil-winrm -i pc1 -u admin -p "%W"', 'nxc smb pc1 -u admin -p %W',
      'mysqladmin -u root password %W', 'mysqladmin password %W', 'mariadb-admin -h db password %W && ls',
      'nmcli dev wifi connect home password %W', 'nmcli c add type wifi wifi-sec.key-mgmt wpa-psk wifi-sec.psk "%W"', 'nmcli con modify home 802-11-wireless-security.psk %W',
      'wpa_passphrase home %W', 'wpa_passphrase "my home" "%W" >> a.conf', "wpa_passphrase 'my home' %W",
      'WiFi.begin("home", "%W");', 'WiFi.begin(ssid, "%W");', 'WiFi.softAP("home", "%W")', 'wifiMulti.addAP("home", "%W");', "wlan.connect('home', '%W')",
      'psexec.py corp/admin:%W@pc1', "secretsdump.py 'corp/admin:%W@pc1'", 'impacket-wmiexec admin:%W@pc1 whoami', 'python3 getTGT.py corp.local/admin:%W -dc-ip pc1'
    ].map(function (text) { return [text.replace('%W', W), W]; }));
    masks([
      ['curl -U "admin:my pass 1" https://x.co', 'my pass 1'], ['nmcli dev wifi connect home password "my pass 1"', 'my pass 1'], ['wpa_passphrase home "my pass 1"', 'my pass 1'], ['wpa_passphrase home sunshineday', 'sunshineday'],
      ['mysqladmin -u root password sunshine', 'sunshine'], ["psexec.py 'corp/admin:W&n|r@26;x@pc1'", 'W&n|r@26;x'], ['psexec.py -hashes 0a1b:2c3d corp/admin@pc1', '0a1b:2c3d']
    ]);
    assert.equal(Core.createVault().sanitize('curl -x p:80 \\\n  -U admin:' + W + ' https://x.co').sanitizedText, 'curl -x p:80 \\\n  -U admin:<HTTP_AUTH_1> https://x.co');
    assert.equal(Core.createVault().sanitize('curl -U a:' + W + ' -u b:' + W + '2 https://x.co').sanitizedText.replace(/_\d>/g, '>'), 'curl -U a:<HTTP_AUTH> -u b:<HTTP_AUTH> https://x.co');
    keeps([
      'WiFi.begin(ssid, password);', 'WiFi.begin("home", WIFI_PASS)', 'WiFi.begin("home");', 'curl -U admin https://x.co', 'curl -U "$PROXY_USER:$PROXY_PASS" https://x.co', 'curl --user-agent a:b https://x.co',
      'mysqladmin -u root password "$NEW_PW"', 'mysqladmin -u root password $NEW_PW', 'mysqladmin password changes the password', 'mysqladmin -u root password <new>', 'mysqladmin status',
      'nmcli dev wifi connect home', 'nmcli dev wifi connect home password "$PSK"', 'nmcli -g 802-11-wireless-security.psk connection show home', 'nmcli dev wifi connect <ssid> password <password>',
      'xfreerdp /port:3390', 'xfreerdp /v:pc1 /p:$PW', 'rdesktop -u admin -p - pc1', 'nxc smb pc1 -u users.txt -p passwords.txt',
      'wpa_passphrase <ssid> <passphrase>', 'wpa_passphrase ssid passphrase', 'wpa_passphrase [ssid] [passphrase]', 'wpa_passphrase command generates a file', 'wpa_passphrase home',
      'psexec.py corp/admin@pc1', 'smbclient.py -k corp/admin@pc1', 'psexec.py -port 445 pc1'
    ]);
  });

  test('a password in a PHP dump, a plist, a pair, Lua, a URL or aligned columns (#211)', function () {
    var W = 'Winter2026pwX';
    masks([
      'Array\n(\n    [user] => admin\n    [password] => %W\n)', 'Array ( [user] => admin [db_password] => %W )', '[password:protected] => %W', '[password:App\\User:private] => %W',
      'array(1) {\n  ["password"]=>\n  string(13) "%W"\n}', '["password":protected]=>\n  string(13) "%W"',
      'DB_PASSWORD\t%W', 'DB_HOST \tdb1 \nDB_PASSWORD \t%W ', "$_SERVER['DB_PASSWORD'] => %W", "$_SERVER['DB_PASSWORD']\t%W",
      '<tr><td class="e">DB_PASSWORD </td><td class="v">%W </td></tr>', "<tr><td class=\"e\">$_SERVER['DB_PASSWORD']</td><td class=\"v\">%W</td></tr>", '<tr>\n<th>password</th>\n<td>%W</td>\n</tr>',
      '<key>API_KEY</key>\n\t<string>%W</string>', '<key>password</key><string>%W</string>',
      '<add value="%W" key="DbPassword" />', "<add value='%W' name='DB_PASSWORD' />", '<input type="text" value="%W" class="a" name="password">',
      "['password', '%W']", "('password', '%W')", '[("user", "admin"), ("password", "%W")]', '[\n  "api_key",\n  "%W"\n]',
      'password = [[%W]]', 'cfg.db_password = [==[%W]==]', '%7B%22password%22%3A%22%W%22%7D', 'a=%7B%22password%22%3A+%22%W%22%2C%22b%22%3A1%7D',
      'NAME        VALUE\nDB_PASSWORD   %W', 'Key      Value\n---      -----\nuser     admin\npassword %W\n', 'VARIABLE\tVALUE\r\nDB_PASSWORD   %W\r\n'
    ].map(function (text) { return [text.replace('%W', W), W]; }));
    masks([['["password"]=>\n  string(12) "Win"ter2026!"\n', 'Win"ter2026!'], ['%22password%22%3A%22p%40ss2026%22', 'p%40ss2026']]);
    keeps([
      '[password] => \n[user] => admin', '[password] => Array', '["password"]=>\n  string(0) ""', '["password"]=>\n  NULL', '<key>UsesPassword</key>\n<true/>', '<key>UsesPassword</key>\n<string>none</string>',
      "['password', 'email']", "('token', 'required')", '["password", "confirmPassword"]', 'password\tvarchar(255)', 'password\tVARCHAR(255)\tNOT NULL', 'user_name\tWinter2026pwX', 'password_changed_at\t2026-12-31T10:00:00Z',
      '<add value="Winter2026pwX" key="Theme" />', '<td>password</td><td>required</td>', 'x = [[Winter2026pwX]]', '%22user%22%3A%22Winter2026pwX%22',
      // weak evidence: a digit, a letter, and a symbol or both cases are needed
      '[password] => 1234567890#', '[password] => Winter-Horse', '[password] => winter-2026-x', '[password] => WINTER2026',
      'NAME       VALUE\ntheme      Winter2026pwX\nDB_PASSWORD\nDB_PASSWORD   (unset)', 'type Login struct {\n  Password   OAuth2Secret\n}', 'NAME   VALUE\na   b\n\nPassword   OAuth2Secret'
    ]);
  });

  test('padding inside the shapes of #209 to #211 sanitizes in linear time', function () {
    ['kind: Secret\ndata:\n  a: ', 'kind: Secret\n- ', '{"kind": "Secret", "data": {', '\\"', '--from-literal=a=', 'create secret ', 'secretGenerator:\n- a=b\n', 'curl -U ', 'nmcli password ', 'psexec.py a/b:', 'mysqladmin password ',
      'wpa_passphrase a ', '[password] => ', '["password"]=>\n', 'password\t', '<td>password</td>', ' value="a" ', "('password', ", 'password = [[', '%22password%22%3A%22', 'NAME  VALUE\n', '<key>password</key>'].forEach(function (unit) {
      [unit.repeat(Math.floor(1e5 / unit.length)), unit + ' '.repeat(1e5), unit + '\n'.repeat(1e5)].forEach(function (text) {
        var started = process.cpuUsage().user;
        Core.createVault().sanitize(text);
        var ms = (process.cpuUsage().user - started) / 1000;
        assert.ok(ms < 3000, JSON.stringify(unit) + ' took ' + ms + ' ms');
      });
    });
  });

  test('padding inside the shapes of #200 to #204 sanitizes in linear time', function () {
    ['password\n', '\x1b[32m', '-----BEGIN PRIVATE ' + 'KEY-----\n', '-----END PRIVATE ' + 'KEY-----\n', 'mnemonic: word ', 'accounts: ["a",', 'password =\n', '--password \\\n', '密钥 '].forEach(function (unit) {
      [unit.repeat(Math.floor(3e5 / unit.length)), unit + ' '.repeat(3e5), unit + '\n'.repeat(3e5)].forEach(function (text) {
        var started = process.cpuUsage().user;
        Core.createVault().sanitize(text);
        var ms = (process.cpuUsage().user - started) / 1000;
        assert.ok(ms < 4000, JSON.stringify(unit) + ' took ' + ms + ' ms');
      });
    });
  });

  test('a password that starts with a slash is not a path (#174)', function () {
    masks(['/8Kx!pQ2vN7', '/x9$Kp!2q', '/Ab3dEf9hJk2mNpQr', '/ab3def9hjk2mnpq='].map(function (v) { return ['DB_PASSWORD=' + v, v]; }));
    keeps(['DB_PASSWORD=/run/secrets/Db2!', 'password=/login', 'password: "/login-v2"', 'password=/reset2?a=1', 'password: /^[A-Z0-9a-z]{8,}$/,']);
  });

  test('a value whose secret name is in a neighbouring field (#171)', function () {
    masks(withP([
      'env:\n  - name: DB_PASSWORD\n    value: %P',
      'env:\r\n  - name: "DB_PASSWORD" # main\r\n    value: "%P"\r\n',
      '- name: dbPass\n  value: %P',
      '- value: %P\n  name: DB_PASSWORD',
      '- value: "%P"\n  name: "dbPass"',
      '"environment": [{"name": "DB_PASSWORD", "value": "%P"}]',
      '{\n  "name": "DB_PASSWORD",\n  "value": "%P"\n}',
      '{"value": "%P", "name": "DB_PASSWORD"}',
      '[{"Key": "SECRET_KEY_BASE", "Value": "%P"}]',
      '{"key": "password", "type": "text", "value": "%P"}',
      '{"key": "DB_CREDENTIALS", "value": "%P"}',
      'environment = [\n  { name = "DB_PASSWORD", value = "%P" }\n]',
      'resource "aws_ssm_parameter" "p" {\n  name = "/prod/db/password"\n  type = "SecureString"\n  value = "%P"\n}',
      'variable "db_password" {\n  type = string\n  default = "%P"\n}',
      '- ParameterKey: DBPassword\n  ParameterValue: %P',
      '--parameters ParameterKey=DBPassword,ParameterValue=%P',
      'helm install a b --set env[0].name=DB_PASSWORD,env[0].value=%P',
      '<property name="password">\n  <value>%P</value>\n</property>',
      '<property>\n  <name>db.password</name>\n  <value>%P</value>\n</property>'
    ]));
    keeps([
      '- name: DB_PASSWORD\n  valueFrom:\n    secretKeyRef:\n      name: db\n      key: password',
      '- name: DB_PASSWORD\n  value: $(DB_PASSWORD)', '- name: DB_PASSWORD\n  value: ${DB_PASSWORD}',
      '- name: DB_PASSWORD\n  value: "{{ .Values.dbPassword }}"', '- name: DB_PASSWORD\n  value: *shared-pw1',
      '- name: TOKEN_TTL\n  value: 3600s-long', '- name: password\n  image: nginx-1.2.3\n- name: x\n  value: hello-world1',
      '{ name = "DB_PASSWORD", value = var.db_password2 }', '{ name: "password", value: form.password1 }',
      'name = "DB_PASSWORD"\n  value = random_password2.db', '{ name: password, value: someValue }', '{ name: "password", value: "Enter your password" }',
      '{"name": "password", "value": "Password"}', '{"name": "password", "value": "required|min:8"}',
      '{"key": "credentials", "value": "same-origin"}', '- name: DB_PASSWORD\n  value: settings.password1'
    ]);
    var res = Core.createVault().sanitize('- name: DB_PASSWORD\n  value: ' + P + '\n- name: LOG_LEVEL\n  value: debug-verbose1\n- name: API_TOKEN\n  value: "' + P + '2"\n');
    assert.equal(res.sanitizedText, '- name: DB_PASSWORD\n  value: <ENV_SECRET_1>\n- name: LOG_LEVEL\n  value: debug-verbose1\n- name: API_TOKEN\n  value: "<ENV_SECRET_2>"\n');
    // one value named from both sides is masked once
    assert.equal(Core.createVault().sanitize('{"name": "password", "value": "' + P + '", "key": "secret"}').sanitizedText,
      '{"name": "password", "value": "<ENV_SECRET_1>", "key": "secret"}');
  });

  test('a line-by-line scan adds a value named on another line to what the line shows itself (#171)', function () {
    var lines = ['- name: DB_PASSWORD', '  value: ' + P + ' # ' + F.EMAIL, 'x'.repeat(4001) + ' ' + F.EMAIL, ''];
    var vault = Core.createVault();
    var blocks = vault.findKeyBlocks(lines);
    assert.deepEqual(vault.scanLine(lines[1], 1, blocks, {}), { totalRedactions: 2, placeholdersUsed: ['<EMAIL_1>', '<ENV_SECRET_1>'] });
    assert.deepEqual(vault.scanLine(lines[2], 2, blocks, {}).placeholdersUsed, ['<EMAIL_1>'], 'a line of any length (#190)');
    assert.equal(vault.scanLine(lines[3], 3, blocks, {}), null);
  });

  test('an unquoted value keeps its #, commas, quotes and brackets (#172)', function () {
    masks([
      'DB_PASSWORD=@', 'export DB_PASSWORD=@', '- DB_PASSWORD=@', '+DB_PASSWORD=@', 'spring.datasource.password=@', 'password: @', 'docker run -e DB_PASSWORD=@ app',
      'docker run --env=DB_PASSWORD=@ app'
    ].reduce(function (rows, line) {
      return rows.concat(['Tr0ub4dor#Horse88', 'Tr0ub4dor,Horse88', 'Tr0ub4dor;Horse88', "Tr0ub4dor'Horse88", 'Tr0ub4dor{Horse88}x', 'Tr0ub[4dor]Horse88', 'abc#Horse88Battery']
        .map(function (value) { return [line.replace('@', value), value]; }));
    }, []).concat(withP([
      'DB_PASSWORD=%P # prod', 'DB_PASSWORD=%P,', 'Server=db;Password=%P;Encrypt=true', 'Password=%P;Encrypt=true', 'password=%P,uid=1', 'password: %P,user: me',
      'mount -o user=a,password=%P,uid=1', '{password: %P}', '{user: a,\npassword: %P}', '[[a,\npassword: %P]]'
    ]), [
      ['DB_PASSWORD={abc}Horse88', '{abc}Horse88'], ['DB_PASSWORD=[abc]Horse88', '[abc]Horse88'], ['DB_PASSWORD=#Horse88Battery', '#Horse88Battery'],
      ['DB_PASSWORD=Horse88]', 'Horse88]'], ['DB_PASSWORD=[abcHorse88', '[abcHorse88'], ["DB_PASSWORD=Horse88+'x", "Horse88+'x"], ['password: Horse88]x', 'Horse88]x'], ['password: Battery[staple]', 'Battery[staple]'], ['PASSWORD=!abcdef next', '!abcdef'], ['-e DB_PASSWORD=abcd(Horse88, app', 'abcd(Horse88']
    ]));
    keeps([
      'password = get_pwd();', 'f(user, password=password)', 'password = hash(pw, salt)', 'password = hashOf(form.password);', 'password = config["db"]["password"]', 'password = argv[2];',
      'password: ctx.token,b', 'api_key=req.body.password,x', 'self.password = config.password,user', 'password: password;x', 'secret: getPwd({a:1,b:2})',
      'token = tokens[i]', 'textToken = tokens[++i];', 'lastToken = code[match.index - 1]', 'password = line[10:]', 'token = getToken(a.b,c);', 'token = process.env.TOKEN,', 'password={password}',
      'password: {type: string}', 'names: Optional[str]', 'token: Optional[Token1] = None', 'password: string[];', 'passwords: [a, b]', 'password: #{pw_value}', 'PASSWORD=#{pw_value}', 'PASSWORD={{pw_value}}', 'PASSWORD=[abcdef]', 'password: #abcdefgh', 'x password=#abcdefgh',
      'credentials: this.#request.credentials,', 'toPass: info.expect?.toPass', 'psk: NodeJS.ArrayBufferView;', '<Input password={form.password} />', "password = 'a' + b;", 'password = f("a")'
    ]);
    assert.equal(Core.createVault().sanitize('password: <DB_PASSWORD_1>#Horse88').sanitizedText, 'password: <DB_PASSWORD_1>#Horse88');
  });

  test('names that end in pass, pw, psk, passcode, jwt key or credentials (#173)', function () {
    masks(withP([
      'dbPass: "%P"', 'smtpPass = "%P"', '{"userPass": "%P"}', 'dbPass=%P', 'DB_PW=%P', 'ROOT_PW="%P"', 'DB_CREDENTIALS=%P', 'credentials: "%P"', 'passcode: %P', 'psk=%P', 'wifiPsk = "%P"',
      'JWT_KEY=%P', 'jwtKey: "%P"', 'config["dbPass"] = "%P"', "define('dbPass', '%P')", '<dbPass>%P</dbPass>', 'const dbPass: string = "%P"', 'dbPass = env.DB_PASS || "%P"'
    ]).concat([['APP_KEY=base64:7mQ2xVb9TnKc4RsWp1LhYd8GfZe3JuAo6NiBtCvXy0E=', '7mQ2xVb9TnKc4RsWp1LhYd8GfZe3JuAo6NiBtCvXy0E=']]));
    keeps([
      'compass: "north-east1"', 'bypass = "north-east1"', 'passed: 12345678', 'BYPASS_MODE=enabled-1', 'fetch(u, {credentials: "include"})', 'credentials: "same-origin"',
      'GOOGLE_APPLICATION_CREDENTIALS=/etc/gcp/key.json', 'GOOGLE_APPLICATION_CREDENTIALS=gcp-key1.json', 'AWS_CREDENTIALS="arn:aws:iam::12:role=x"', 'credentials: "12345678"',
      'creds = service_account.Credentials(info)', "withCredentials([string(credentialsId: 'id1', variable: 'X')])", 'max_tokens: 4096000'
    ]);
  });

  test('passwords after a Chinese label (#173)', function () {
    masks(withP(['数据库密码：%P', '密码: %P', '密码是 %P', '密码为%P，请保密', '密碼為：%P。', '"密码": "%P"', "'口令' => '%P'", '口令=%P', '密码：“%P”', '登录密码: %P.'])
      .concat([['密码：CorrectHorseBattery', 'CorrectHorseBattery'], ['密码：83920174', '83920174']]));
    keeps(['密码：请联系管理员', '密码长度为 8 到 16 位', '"密码": "Password"', '密码: Password', '密码是 required', '密码：Forgotten your password', '密码：$DB_PASS', '密码：************']);
  });

  test('a password that starts with a dollar sign is no variable (#174)', function () {
    var D = '$ummer2026!Prod';
    masks(["DB_PASSWORD='@'", 'DB_PASSWORD=@', 'password: "@"', '{"password": "@"}', '<password>@</password>', "mysql -u root -p'@' app", "curl -u admin:'@' https://x.example",
      "curl -u 'admin:@' https://x.example", 'The password is @'].map(function (text) { return [text.split('@').join(D), D]; }));
    masks([['password: "$a-b!c"', '$a-b!c'], ['password: "$ecret@host9"', '$ecret@host9'], ['password: "$1abcdef"', '$1abcdef'], ['password: "$row[password]!"', '$row[password]!']]);
    keeps(['$DB_PASS', '${DB_PASS}', '$DB_PASS-suffix', '$DB_USER:$DB_PASS', '$DB_USER$DB_PASS', '$env:DB_PASS', '$DB_PASS@host1', '$(cat /run/secret)', '$[variables.pw]', '$$DB_PASS', '$password',
      '$this->password', '$cfg.db.password', '$Config::password', '$request->input(9)', '$get_pw(12)', '$DB_PASS&user=1', '$DB_PASS>out.txt', '$2b$10$abcdefghijklmnopqrstuv',
      '$argon2id$v=19$m=65536', '$19.99/mo', '$100,000', '$pw goes here!', '$ummer2026', '$DB_PASS\\n', '$HOME/$DB_PASS']
      .map(function (value) { return 'password: "' + value + '"'; }).concat(['DB_PASSWORD=$(cat /run/secret)', 'mysql -p"$DB_PASS" app', 'curl -u "$USER:$PASS" https://x.example']));
  });

  test('a value whose secret name is a column header (#181)', function () {
    masks(withP([
      'id,username,password\n1,svc,%P\n2,bob,\n', 'username,password\r\nsvc,%P\r\n', '"id","user name","Password"\n"1","svc","%P"\n', 'id;user;password\n1;svc;%P',
      'id\tuser\tpassword\n1\tsvc\t%P\n', 'id,note,password\n1,"a, b ""q""\nc",%P\n', ',username,password\n0,svc,%P\n', 'id, username, password\n1, svc, %P\n',
      'username, password\nsvc, %P\n', 'userName,apiKey\nsvc,%P\n', '用户名,密码\nsvc,%P\n', 'id,password\n<ID_1>\n1,%P\n',
      ' id | username |  password  \n----+----------+------------\n  1 | svc      | %P\n(1 row)\n', '  password  \n------------\n %P\n(1 row)\n',
      '+----+------------+\n| id | password   |\n+----+------------+\n|  1 | %P |\n+----+------------+\n', '+------------+\n| password   |\n+------------+\n| %P |\n+------------+\n',
      '┌────┬──────────┐\n│ id │ password │\n├────┼──────────┤\n│ 1  │ %P │\n└────┴──────────┘', 'id|username|password\n1|svc|%P\n',
      '| User | Password |\n|---|---|\n| svc | `%P` |\n', '-[ RECORD 1 ]-------\nid       | 1\npassword | %P\n',
      "[('id', 'username', 'password'), (1, 'svc', '%P'), (2, 'x', None)]", "('id', 'password')\n(datetime.date(2026, 1, 2), '%P')", '[["id","password"],["a","%P"]]',
      '     1\tid,password\n     2\t1,%P\n', '+id,password\n+1,%P\n', 'Output: id,password\n1,%P\n'
    ]));
    masks([['id,password\n1,letmein\n', 'letmein'], [' id | password \n----+----------\n  1 | correct horse battery\n', 'correct horse battery'],
      ['+----+------------+\n| id | password   |\n+----+------------+\n|  1 | Tarn|7vex  |\n+----+------------+\n', 'Tarn|7vex']]);
    masks(withP(['    Key Content            : %P\n', '    关键内容            : %P\r\n', '    Schlüsselinhalt            : %P\n']));
    masks([['    Key Content            : correct horse battery', 'correct horse battery']]);
  });

  test('a table without a secret column, code and prose stay as they are (#181)', function () {
    keeps([
      'id,username,city\n1,svc,Tarn7vexol\n', 'Enter your password, then look at this:\nid,username,city\n1,svc,Tarn7vexol\n', 'id,password\n1,NULL\n2,\n3,(null)\n4,[NULL]\n5,********',
      '+----+----------+\n| id | password |\n+----+----------+\n|  1 | NULL     |\n+----+----------+\n(1 row)\n', '  password  \n------------\n \n(1 row)\n',
      'user,password_last_changed,password_enabled\nsvc,2026-01-02T00:00:00,not_supported1', 'token,count\nhelloworld,5', 'SELECT id,username,password\nFROM users,accounts,orders2',
      'id,password\n\nTarn7vexol,x1,y2\n', 'id,"pass\nword",password\nabcd1234,Tarn7vexol\n', 'token,count\nhelloworld again,5\n1234-5678,6\n', '| Secret | Description |\n|---|---|\n| `NPM_TOKEN` | to publish1 |\n| deploy key | must be 8 long |', 'password | user\nTarn7vexol | svc',
      'function f(\n  username, password,\n  email1, address2,\n)', 'login(user, password)\nlogin(a1, b2password)', '"password","x"; "a"\n"Tarn7vexol","y"; "b"',
      'fields = [("user", "password"), ("email", "api_token")]', "[['Provider.c1.refreshToken', 'r'], ['Provider.c1.idToken1', 'i']]", "('a', 'password'\n('b', 'Tarn7vexol')", '["password" "b"]',
      'Password\n--------\nYour passwd1 rule\n', 'Key Content: the intro to x1', '    Key Content            : <ENV_SECRET_1>',
      '"' + new Array(302).join('password","') + '"', '["' + new Array(302).join('password","') + 'b"]'
    ]);
  });

  test('passwords in database dumps, name and value rows and columns aligned with blanks (#182)', function () {
    masks(withP([
      "INSERT INTO users (id, username, password) VALUES (1, 'svc', '%P');", "insert into public.users(id,password)\nvalues\n(1,'it''s'),\n(NOW(),'%P'::text)",
      "INSERT IGNORE INTO `users` (`password`, `n`) VALUES (NULL, 1.5), ('%P', 2)", 'COPY public.users (id, password) FROM stdin;\n1\t\\N\n2\t%P\n\\.\n\nTarn7vexol\tx1y2z3w4\n',
      '| Setting | Value |\n|---|---|\n| admin_password | %P |\n', '| `DB_PASSWORD` | `%P` |', '│ password │ %P │',
      'NAME   PASSWORD            AGE\nsvc    %P   3d\n', '   id username           password\n0   1      svc  %P\n', 'USER  PASSWORD\nsvc   %P\n'
    ]));
    keeps([
      "INSERT INTO users (id, name) VALUES (1, 'Tarn7vexol');", 'INSERT INTO users (id, password) VALUES (?, ?)', "INSERT INTO users (id, password) VALUES ($1, crypt($2, gen_salt('bf')))",
      "INSERT INTO users (id, password) VALUES (1, 'Tarn7vexol", 'COPY users (id, name) FROM stdin;\n1\tTarn7vexol\n\\.', 'COPY users (id, password) FROM stdin;\n1\n',
      "| password | The user's password, 8 long |", '| password | required |', '| user | Tarn7vexol |', 'type U struct {\n  Password    string\n  Address2    string\n}',
      'user    password\n\nTarn7vexol x1y2z3w4', 'user    password\nTarn7vexol x1', 'user    password   age\nsvc     required   3d',
      'id   note         password\n1    build4217\n', 'user    password   age\nbuild4217xyzabcdefgh  3d\n'
    ]);
  });

  test('the output of a command that prints one bare password (#181)', function () {
    var read = 'security find-generic-password -s app -w';
    [
      [read, 'correct horse 9\n', '<ENV_SECRET_1>\n'], ['security find-internet-password -wa me 2>&1', 'letmein\n', '<ENV_SECRET_1>\n'],
      [read, 'security: SecKeychainSearchCopyNext: The item was not found.\n', null], [read + '; ls -l', 'letmein\ntotal 8\n', '<ENV_SECRET_1>\ntotal 8\n'],
      ['echo "$(' + read + ')"', 'letmein', '<ENV_SECRET_1>'], ['PW=$(' + read + ')\necho done', 'done\n', null], [read + ' >/dev/null && echo stored', 'stored\n', null],
      [read + ' | pbcopy; echo copied', 'copied\n', null], ['security find-generic-password -s app', 'letmein\n', null],
      ['sudo nmcli -s -g 802-11-wireless-security.psk connection show Home', 'letmein\n', '<ENV_SECRET_1>\n'], ['nmcli -g NAME connection', 'Home-net\n', null],
      [['secret-tool lookup app db'], 'Output: letmein\nExit Code: 0\n<exited with exit code 0>', 'Output: <ENV_SECRET_1>\nExit Code: 0\n<exited with exit code 0>'],
      ['secret-tool lookup app db', 'password=<ENV_SECRET_1>', null], [undefined, 'letmein', null]
    ].forEach(function (row) {
      assert.equal(Core.createVault().sanitize(row[1], { command: row[0] }).sanitizedText, row[2] || row[1], String(row[0]));
    });
  });

  test('a password given by position in a call (#185)', function () {
    masks(withP([
      'requests.get(url, auth=("svc_user", "%P"))', "session.auth = ('svc_user', '%P')", 'HTTPBasicAuth("svc", "%P")', 'server.login("ops_user", "%P")',
      'ftp.login(user, r"%P")', 'cx_Oracle.connect("app", "%P", "db/XE")', 'requests.get(\n  url,\n  auth=(\n    "svc_user",\n    "%P",\n  ),\n)',
      'DriverManager.getConnection(url, "app", "%P");', 'ds.getConnection("app", "%P");', 'new UsernamePasswordAuthenticationToken("app", "%P")',
      'new PasswordAuthentication("app", "%P".toCharArray())', 'new NetworkCredential("app", @"%P", "CORP")',
      'new mysqli("db.internal", "app", "%P", "shop");', "new PDO('mysql:host=db;dbname=shop', 'app', '%P');", "'auth' => ['app', '%P'],",
      'req.SetBasicAuth("app", "%P")', 'smtp.PlainAuth("", "app", "%P", host)', 'client.get(u).basic_auth("app", Some("%P"))',
      'sql.Open("mysql", "app:%P@tcp(db:3306)/shop")', 'DSN=app:%P@unix(/run/mysqld.sock)/shop',
      'new Sequelize("shop", "app", "%P", { dialect: "mysql" })', 'login("o\\"ps", "%P")', 'redis.auth("%P")',
      "await page.fill('#password', '%P');", "page.locator('#password').fill('%P')", "page.getByLabel('Password').first().fill('%P')",
      "cy.get('#user').type('ops'); cy.get('#password').clear().type('%P{enter}')", "cy.get('#password')\n  .type('%P')",
      'driver.find_element(By.ID, "password").send_keys("%P")', 'driver.findElement(By.id("password")).sendKeys("%P");', 'passwordInput.sendKeys("%P")',
      'user.type(screen.getByLabelText("Password"), "%P")'
    ]));
    keeps([
      'login("user", password)', 'login("user", os.environ["PW"])', 't("title", "Sign in to continue")', 'login()', 'login("user", "wrong user or password")',
      'login("user", "/home/ops2")', 'login("user", f"{prefix2}")', 'HTTPBasicAuth("app", f"{user}:{pw}")', 'new PDO($dsn, "app", "$DB_PASS")', 'new PDO($dsn, "app", "changeme")',
      'HTTPBasicAuth("app", "<ENV_SECRET_7>")', 'HTTPBasicAuth("app", "%DB_PASS%")', 'auth: ["repo:read", "repo:status2"]', 'auth = ("one-value-1")', 'oauth = ("client-1", "secret-name-1")',
      'fmt.Sprintf("%s:%s@tcp(%s)/shop", u, p, h)', '"app:$DB_PASS@tcp(db)/shop"', 'root:@tcp(db)/shop', 'listen@tcp(db)',
      "page.fill('#email', 'ops-team-1')", "cy.get('#name').type('ops-team-1')", "type('ops-team-1')", "cy.get('#password').type('{selectall}')",
      "page.getByLabel('Password').fill('required|min:8')", 'Fix the login (`ticket-161`) first', 'login("' + 'a'.repeat(500) + '", "Tr0ub4dor-Horse88")'
    ]);
  });

  test('a login written as a pair of user name and password (#186)', function () {
    masks(withP([
      'Staging login: admin / %P', 'creds: admin:%P', 'The credentials are admin / %P', 'user/pass: admin/%P', 'username/password: administrator / %P', 'Username and password: ops, %P',
      'Credentials for staging: ops_user / %P.', '**Login:** `ops` / `%P`', '"creds": "ops:%P"', 'Login details:\n  ops / %P\n', 'log in to it: login with ops / %P', 'login: ops | %P', 'login: alice, %P',
      '账号密码：admin / %P', '账号/密码：administrator / %P', '用户名密码 ops123 / %P', '登录信息 admin/%P', '测试账号：ops:%P', '帳號密碼：admin，%P', '账号密码是 ops2024 %P。', '账号密码：admin123/%P'
    ]).concat([['login: admin/admin2024', 'admin2024'], ['creds: ops:summer-24', 'summer-24'], ['登录 root/qwe123', 'qwe123'], ['login: alice/Ab1#efgh', 'Ab1#efgh']]));
    var mail = Core.createVault().sanitize('login: ops@example-corp.io / ' + P);
    assert.equal(mail.sanitizedText, 'login: <EMAIL_1> / <ENV_SECRET_1>');
    keeps([
      'login: yes / no', 'credentials: read/write', 'login: /auth/callback', 'login: auth/oauth2', 'login: POST /api/v1/login', 'login: https://example.com/a1B2c3d4', 'login: 10:20:30pm',
      'credentials: arn:aws:iam::role/Ops-1', 'credentials:\n  username: ops-team-1', 'login: user / $DB_PASS', 'login: admin / <password>', 'login: works, see step-2 below',
      'login: ok then step-24 follows', 'login: ok step-24', 'user/pass: see wiki-page-2', 'creds: a/b2/c3/d4.json', '登录 ios/android', '账号信息：见 wiki/page-2', 'login: page:login_v2'
    ]);
  });

  test('session cookies in headers, curl, HAR and cookie files (#187)', function () {
    var hex = '0f1e2d3c4b5a69788796a5b4c3d2e1f0';
    var cookies = {
      'connect.sid': 's%3AT3stOnlyAbCdEfGhIjKlMnOpQrStUv12.Zz9yXwVuTsRqPoNmLkJiHgFeDcBa%2B87654321%2Fq', 'wordpress_logged_in_0a1b': 'ops%7C1798761600%7CT3stOnlyAbCd%7C' + hex,
      JSESSIONID: hex.toUpperCase(), sid: hex, '.AspNetCore.Identity.Application': 'CfDJ8T3stOnly-AbCdEfGhIjKl_MnOpQrStUv', _session_id: hex, 'ASP.NET_SessionId': 'q1w2e3r4t5y6u7i8o9p0asdf',
      PHPSESSID: 'k3v9q8r7s6t5u4v3w2x1y0z9ab', '__Secure-1PSIDTS': 'sidts-T3stOnlyAbCdEf/GhIj', remember_token: '42|T3stOnlyAbCdEf', auth: 'letmein42', d: 'xoxd-T3stOnly%2BAbCd'
    };
    Object.keys(cookies).forEach(function (name) {
      var value = cookies[name];
      var pair = name + '=' + value;
      masks([
        'GET / HTTP/1.1\nCookie: ' + pair, 'cookie: theme=dark; ' + pair + '; lang=en', 'Set-Cookie: ' + pair + '; Path=/; Expires=Wed, 30 Dec 2026 10:00:00 GMT; HttpOnly; SameSite=Lax',
        "curl https://example.com -b 'theme=dark; " + pair + "'", 'curl --cookie ' + pair + ' https://example.com', "-H 'cookie: _ga=GA1.1.1234567890.1700000000; " + pair + "' \\",
        'headers = {"Cookie": "' + pair + '"}', '"headers":[{"name":"Cookie","value":"theme=dark; ' + pair + '"}]', '"cookies":[{"name":"' + name + '","value":"' + value + '","path":"/"}]',
        '[\n{\n "httpOnly": true,\n "name": "' + name + '",\n "path": "/",\n "session": true,\n "value": "' + value + '"\n}\n]', 'cookies = {\n  "theme": "dark-mode-2",\n  "' + name + '": "' + value + '",\n}',
        'cookie\ntheme=dark; ' + pair, 'document.cookie = "' + pair + '"', "cookies().set('" + name + "', '" + value + "')", '.example.com\tTRUE\t/\tFALSE\t1798761600\t' + name + '\t' + value
      ].map(function (text) { return [text, value]; }));
    });
    masks([['Cookie: sid=abcdefghijklmnop', 'abcdefghijklmnop']]);
    var two = Core.createVault().sanitize('Cookie: sid=' + hex + '; theme=dark; auth_token=T3stOnly-42-AbCd');
    assert.equal(two.sanitizedText, 'Cookie: sid=<ENV_SECRET_1>; theme=dark; auth_token=<ENV_SECRET_2>');
    keeps([
      'Cookie: theme=dark; lang=en; _ga=GA1.1.1234567890.1700000000', 'Cookie: auth=disabled; a=b', 'Set-Cookie: sid=deleted; Path=/; Max-Age=0', 'Cookie: session=<your-session-id>', 'Cookie: sid=${SESSION_ID_1}; a=b',
      'cookie: session=/account/home2', 'cookie = token=getToken2()', 'Cookie: author=ops-team-12', 'Cookie: sid=your-session-id-1', 'Cookie: last_auth=2026-12-30T10:00:00Z', 'Set-Cookie: sid=...',
      '"cookies":[{"name":"theme","value":"dark-mode-2"}]', "cookies.set('theme', 'dark-mode-2')", 'the cookie: a session cookie', 'tail -b 100 app.log'
    ]);
  });

  test('router, account-file and server passwords (#188)', function () {
    masks(withP([
      'enable password %P', 'enable secret 0 %P', 'sw1(config)#enable secret level 15 5 %P', 'enable password 7 %P', 'username admin privilege 15 secret %P', 'username admin password 7 %P',
      'username ops password %P encrypted privilege 15', 'snmp-server community %P RO', 'snmp-server host 203.0.113.9 version 2c %P', 'rocommunity %P 203.0.113.0/24',
      'crypto isakmp key %P address 203.0.113.9', 'radius-server host 203.0.113.9 key %P', 'tacacs-server key 7 %P', ' neighbor 203.0.113.2 password %P', ' ip ospf message-digest-key 1 md5 %P',
      '  key-string %P', ' pre-shared-key ascii-text "%P";', ' wpa-psk ascii 0 %P', 'line vty 0 4\n password %P\n login', ' key 7 %P', 'local-user admin password irreversible-cipher %P',
      'snmp-server user ops grp v3 auth sha %P', 'encrypted-password "%P";', 'ops * %P *', 'ops pptpd "%P" 203.0.113.7',
      'echo "deploy:%P" | chpasswd', "echo 'deploy:%P' | sudo chpasswd", 'chpasswd <<< "deploy:%P"', 'echo %P | passwd --stdin deploy',
      'sqlplus app/%P@//db.example.com:1521/XE', 'sqlplus -S app/%P@XE @run.sql', 'sqlplus app/%P', 'expdp app/%P@XE directory=d dumpfile=a.dmp', 'impdp userid=app/%P@XE', 'rman target sys/%P@XE',
      '------b\r\nContent-Disposition: form-data; name="password"\r\n\r\n%P\r\n------b--', 'form-data; name="api_key"\nContent-Type: text/plain\n\n%P\n',
      '--data-raw $\'form-data; name="password"\\r\\n\\r\\n%P\\r\\n--b\''
    ]));
    var b64 = 'VDNzdE9ubHktNDI=';
    masks(['S: 334 UGFzc3dvcmQ6\nC: ' + b64, "reply: b'334 UGFzc3dvcmQ6\\r\\n'\nreply: retcode (334); Msg: b'UGFzc3dvcmQ6'\nsend: '" + b64 + "\\r\\n'", '334 UGFzc3dvcmQ6\r\n' + b64 + '\r\n235 OK', 'AUTH PLAIN ' + b64]
      .map(function (text) { return [text, b64]; }));
    var A = 'T3stOnlyAbCdEfGhIjKlMnOpQrStUvWxYz0123456789./abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVW';
    function hash(parts) { return '$' + parts.join('$'); }
    var hashes = [
      hash(['6', 'saltsalt', A.slice(0, 86)]), hash(['6', 'rounds=656000', 'saltsalt', A.slice(0, 86)]), hash(['5', 'saltsalt', A.slice(0, 43)]), hash(['y', 'j9T', A.slice(0, 22), A.slice(0, 43)]),
      hash(['1', 'saltsalt', A.slice(0, 22)]), hash(['apr1', 'saltsalt', A.slice(0, 22)]), hash(['2b', '12', A.slice(0, 53)]), hash(['2y', '10', A.slice(0, 53)]),
      hash(['argon2id', 'v=19', 'm=65536,t=3,p=4', A.slice(0, 22), A.slice(0, 43)]), hash(['9', A.slice(0, 14), A.slice(0, 43)]), hash(['P', 'B' + A.slice(0, 30)]),
      'pbkdf2_sha256$600000$saltsalt$' + A.slice(0, 43) + '='
    ];
    hashes.forEach(function (value) {
      masks(['deploy:' + value + ':19700:0:99999:7:::', 'deploy:' + value, 'the hash is ' + value + ' here', '"' + value + '"', 'enable secret 9 ' + value].map(function (text) { return [text, value]; }));
      [value.replace(/\$/g, '\\$'), value.replace(/\$/g, '$$$$')].forEach(function (escaped) { masks([['- "traefik.users=ops:' + escaped + '"', escaped]]); });
    });
    masks([['secret "$9$T3stOnly-AbCd"; ## SECRET-DATA', '$9$T3stOnly-AbCd']]);
    var user = Core.createVault().sanitize('snmp-server user ops grp v3 auth sha T3stOnly-Auth1 priv aes 128 T3stOnly-Priv1');
    assert.equal(user.sanitizedText, 'snmp-server user ops grp v3 auth sha <CLI_PASSWORD_1> priv aes 128 <CLI_PASSWORD_2>');
    keeps([
      'no snmp-server community', 'snmp-server community public RO', 'username admin privilege 15', 'username and password required', 'enable password authentication', 'enable password login2 for all users',
      'sqlplus /nolog', 'sqlplus / as sysdba', 'sqlplus @scripts/run-2', 'sqlplus app/$DB_PASS@XE', 'enable secret $PASS', '  password varchar(255)', '  password String?', 'echo "deploy:$PW" | chpasswd',
      '0 * 1-5/2x * *', 'form-data; name="title"\n\nRelease-42', 'form-data; name="password"\n\n$PASSWORD', 'AUTH PLAIN authentication', '334 VXNlcm5hbWU6\nb3BzLXVzZXI=', '$1$short$abc', '$2b$10$abcdefghijklmnopqrstuv'
    ]);
  });

  test('a line that a tool numbered or prefixed with its file hides what the bare line hides (#191)', function () {
    var prefixes = [
      '.env:', '.env:3:', './config/app.env:12:', '/srv/app/.env:', 'config/app.env:12:5:', 'C:\\app\\.env:3:', 'Dockerfile:7:', 'Dockerfile:', 'HEAD~1:config/.env:3:', 'main:.env:', 'My Notes/app.env:3:',
      '.env-3-', './config/app-2.env-12-', 'Makefile-4-', '3:', '12: ', '3-', '     3\t', '     3→', '  3 | ', '   3 │ ', '3. ', 'web-1  | ', 'shop_db_1 | ', '[pod/web-7d9/app] ', '[INFO] '
    ];
    var lines = [
      'DB_PASSWORD=%P', 'export API_KEY="%P"', 'password: ab#%P', 'DB_PASSWORD=ab#{%P,x', 'ENV DB_PASSWORD=%P', '  "password": "%P",', 'enable secret 5 %P', 'dbPass=%P', '密码：%P'
    ];
    prefixes.forEach(function (prefix) {
      lines.forEach(function (line) {
        var text = line.replace('%P', P);
        var vault = Core.createVault();
        vault.sanitize(text);
        var secret = Object.keys(vault.tokenToSecret).map(function (token) { return vault.tokenToSecret[token]; });
        assert.equal(secret.length, 1, text);
        masks([[prefix + text, secret[0]]]);
      });
    });
    masks(withP([
      '.pgpass:1:db.example.com:5432:shop:app:%P', '.npmrc:2:_password=%P',
      'app.yml:3:- name: DB_PASSWORD\napp.yml:4:  value: %P', '     3\t- name: DB_PASSWORD\n     4\t  value: %P', 'app.yml:3:password: |\napp.yml-4-  %P', '3→password: >-\n4→  %P\n5→user: app',
      '<ENV_SECRET_1> is masked\n.env:3:DB_PASSWORD=%P'
    ]).filter(function (row) { return row[0].indexOf('<ENV') < 0; }));
    var second = Core.createVault();
    second.sanitize('.env:2:API_KEY=' + P);
    assert.equal(second.sanitize('.env:2:API_KEY=<ENV_SECRET_1>\n.env:3:DB_PASSWORD=x1' + P).sanitizedText, '.env:2:API_KEY=<ENV_SECRET_1>\n.env:3:DB_PASSWORD=<ENV_SECRET_2>');
    keeps([
      'src/a.ts:9:password: string', 'src/a.ts:9:  password: string;', 'a.py:4:token=get_token()', 'src/a.ts:password: string', 'src/a.ts-9-const token = req.headers.token', '.env:3:DB_PASSWORD=$DB_PASSWORD', '.env.example:3:DB_PASSWORD=changeme',
      'https://example.com:8080:token', 'eas secret:create', 'docs/a.md:3:The token: see the docs', '12: max_tokens: 4096', '1. password: string', 'web-1  | token count: 12', '12:30:45 token refreshed', 'a.go:3:\tToken string `json:"token"`'
    ]);
  });

  test('a password after a bold, HTML or spaced label, and one alone below its label (#192)', function () {
    masks(withP([
      '## Staging\n**URL:** https://staging.example.com\n**User:** admin\n**Password:** %P', '**Password**: %P', '**Password: %P**', '- **Password** - %P', '**Password:** `%P`', '**Password: `%P`**', '**Password: "%P"**', '*Password:* %P', '__Password:__ %P',
      '<b>Password:</b> %P', '<strong>Password</strong>: %P<br>', '<li>Password: %P</li>', '<td>Password</td><td>%P</td>', '<dt>Password</dt>\n<dd>%P</dd>', '**密码：** %P', '**密码**：%P', '**密码是** %P',
      '***Password:*** %P', '- `password`: `%P`', '**`DB_PASSWORD`:** `%P`', '**Admin password (temporary):** %P', '**Password for staging:** %P', '**Password** is %P', '**Password:** "%P"', '**Password:** %P (change it)', '**Password:** %P, then log in', '**Password:** %P\\\n**User:** a',
      '**🔑 API Key:** %P', 'API Key: %P', '- Access Key: `%P`', 'The API key is %P', '**Auth token:** %P', '(**Password:** %P)',
      'Password:\n%P', '**Password:**\n\n%P', '**Password:**\n```text\n%P\n```', '密码：\n%P', '2: **Password:** %P'
    ]));
    masks([
      ['**API Key:** k7mq2vr9tlpz4wn', 'k7mq2vr9tlpz4wn'], ['**Password:** 48151623', '48151623'], ['**密码：** 48151623', '48151623'], ['**Password:** hunter2!', 'hunter2!'], ['**Password: hunter2***', 'hunter2*'],
      ['**Password:** a<b(c)9*', 'a<b(c)9*'], ['**Password:** a"b\'c9$x', 'a"b\'c9$x'], ['**Password:** Winter(2026)', 'Winter(2026)']
    ]);
    keeps([
      '**Password:** required', '**Token:** see the docs', '**Password:** at least 12 characters', '*password = buf2x3y', '*password = buffer2;', '**Token:** OAuth2.0', '**Access key:** Ctrl+Shift+1', '**Password:** <your-password>',
      '**API key:** [Get one2](https://x.y/z1)', '**API key:** https://x.y/Keys1', '**Password:** ${DB_PASSWORD}', '**Password:** `DB_PASSWORD`', '**PASS**: Test12Login', '**Max tokens:** 128000', '**Token:** 48151623', 'API key: required',
      'password:\n  type: string', 'Password:\nstep2 is next', 'Private key: /etc/ssl/key2.pem', '<label>Password: <input></label>', '<p>Token: {token.id2}</p>', '<b>TOKEN</b>=<i>&lt;TOKEN_1&gt;</i>', '**Password:** ab1**', '**Password:** v2-login page', '<td>Web Token</td><td><code>eyJ[A-Za-z0-9]+</code></td>'
    ]);
  });

  test('a secret typed into a signing, encryption or cookie call, also in a byte wrapper (#193)', function () {
    masks(withP([
      "jwt.sign({ id: user.id }, '%P', { expiresIn: '1h' })", "jwt.verify(token, '%P', cb)", "crypto.createHmac('sha256', '%P')", "app.use(cookieParser('%P'))", 'jwt.encode(payload, "%P", algorithm="HS256")',
      "jwt.decode(token, '%P', algorithms=['HS256'])", 'hmac.new(b"%P", msg, hashlib.sha256)', "JWT::encode($p, '%P', 'HS256')", 'Keys.hmacShaKeyFor("%P".getBytes())', '.signWith(SignatureAlgorithm.HS256, "%P")',
      'token.SignedString([]byte("%P"))', 'new SymmetricSecurityKey(Encoding.UTF8.GetBytes("%P"))',
      "JWT::decode($t, new Key('%P', 'HS256'))", 'JWT.encode payload, "%P", "HS256"', 'jwtVerify(token, new TextEncoder().encode("%P"))', 'new SignJWT(p).sign(new TextEncoder().encode("%P"))', 'hmac.New(sha256.New, []byte("%P"))',
      'hmac.new("%P".encode("utf-8"), msg)', 'hmac.new(bytes("%P", "utf-8"), msg)', 'Keys.hmacShaKeyFor("%P".getBytes(StandardCharsets.UTF_8))', '.signWith(Keys.hmacShaKeyFor("%P".getBytes()), alg)', "hash_hmac('sha256', $data, '%P')",
      'OpenSSL::HMAC.hexdigest("SHA256", "%P", data)', "CryptoJS.AES.encrypt(JSON.stringify({ a: 1 }), '%P')", 'Algorithm.HMAC256("%P")', 'new SecretKeySpec("%P".getBytes(), "AES")', "createCipheriv('aes-256-cbc', Buffer.from('%P', 'utf8'), iv)",
      'jwtSecret := []byte("%P")', "const secret = new TextEncoder().encode('%P')", 'JWT_SECRET = bytes("%P", "utf-8")', 'var secretKey = Encoding.UTF8.GetBytes("%P");', 'var jwtKey = []byte("%P")'
    ]));
    // a payload or a callback longer than the other calls may be
    ["jwt.verify(token, '%P', function (err) {\n%F})", "jwt.sign({\n%F}, '%P')"].forEach(function (text) {
      var long = text.replace('%F', '  name: user.name,\n'.repeat(text.indexOf('%F') > 20 ? 200 : 40));
      assert.equal(Core.createVault().sanitize(long.replace('%P', P)).sanitizedText, long.replace('%P', '<ENV_SECRET_1>'));
    });
    keeps([
      'jwt.sign(payload, process.env.JWT_SECRET)', 'jwt.sign(payload, privateKey)', "createHmac('sha256', key)", 'jwt.decode(token)', 'new TextEncoder().encode("Release2026pwX")', "const data = Buffer.from('Release2026pwX')", 'hmac.new(key, msg, hashlib.sha256)',
      "createHmac('sha256', getKey('hmac-key2'))", '.signWith(key, SignatureAlgorithm.HS256)', 'JWT.encode payload, secret, "HS256"', 'createHmac(algorithm, secret).update("Release2026pwX")', 'secretKey = Buffer.from(process.env.SECRET_KEY2, "base64url")',
      'new SymmetricSecurityKey(Encoding.UTF8.GetBytes(config["Jwt:Key"]))', 'jwt.sign(payload, `${secret2222}`)', 'jwt.verify(token, Buffer.from('
    ]);
  });

  test('a secret inside an object or a YAML block named after it (#194)', function () {
    masks(withP([
      '{\n  "db_password": {\n    "sensitive": true,\n    "type": "string",\n    "value": "%P"\n  },\n  "url": {\n    "type": "string",\n    "value": "Release-2026b"\n  }\n}',
      '{"db_password":{"sensitive":true,"type":"string","value":"%P"},"url":{"value":"Release-2026b"}}', '"adminPassword": {"value": "%P"}', '"adminPassword": {\n  "value": "%P"\n}', '"api_key":\n{\n  "value": "%P"\n}',
      '"DbPassword": {"Type": "String", "NoEcho": true, "AllowedPattern": "[a-z]{3}", "Default": "%P"}', 'db_password = {\n  type = "string"\n  sensitive = true\n  value = "%P"\n}', '"dbPass": {"value": "%P"}', "apiToken: { type: String, defaultValue: '%P' }",
      'Parameters:\n  DbPassword:\n    Type: String\n    Default: %P\n  Name:\n    Default: Release-2026b\n', '  DbPassword:\r\n    Type: String\r\n\r\n    Default: "%P"\r\n', 'dbPass:\n  value: %P',
      'inputs:\n  password:\n    description: x\n    required: true\n    default: %P # test\n  region:\n    default: us-east-1b\n', "password: # the db\n\n  # note\n  default: '%P'"
    ]));
    masks([['"password": {"value": "mauve horse battery staple"}', 'mauve horse battery staple']]);
    keeps([
      '"password": {"type": "string", "default": ""}', 'password:\n  type: string', 'password:\n  type: string\nother:\n  default: Release-2026b', '"token": {"value": null}', '"token": {"value": "${{ secrets.TOKEN }}"}', 'token:\n  default: ${{ github.token }}',
      '"password": {"label": {"value": "Release-2026b"}}', 'password:\n  schema:\n    default: Release-2026b', '"password": {"value": "password"}', '"password": {"value": "Enter your password"}', 'password:\n  default: Your password here',
      '"password": {"type": "string"}, "value": "Release-2026b"', 'password:\n  value: *anchor1x', 'password:\n  value: |\n', 'password:\n  value: !Ref DbPassword1', 'password: { value: form.password1 }', 'password:\n  type: a\rb\n'
    ]);
  });

  test('300 KB of names, values and references sanitizes and scans in linear time (#171, #172, #174, #181, #182, #185, #186, #187, #188, #191, #192, #193, #194)', function () {
    ['name: password\n', 'name: password,', '{"value":"abcdefgh",', '"key":"password","a":"b","c":"d",', '<name>password</name>', 'variable "password" {\n a = b\n', '密码是abc', 'dbPass ', 'DB_PASSWORD=a,',
      'id,password\n1,"a\n', '"password","a\n""', ' password\n------\n', 'password | b\n---+---\n a | b\n', '("password","b"),', '("(",', '-[ RECORD 1 ]\npassword | abcdefg\n', 'Key Content : ',
      "INSERT INTO t (password) VALUES ('a'),", 'INSERT INTO t (', 'COPY t (password) FROM stdin;\na\n', '| password | abcdefg1 |\n', 'id  password  b\n1   abcdefg1  c\n',
      'login(', 'login("', 'auth=(', 'type(', '(a).type("b")', 'a.b().', 'a:b@tcp(',
      'login: a / ', 'login ', 'user and pass for a b ', 'creds: a:b', '账号密码', '登录：a/',
      'Cookie: a=b; ', 'cookie\n', ' -b a=', '"cookies":[{"name":"a","b":"c",', 'cookies={', 'cookies.set("a",', 'a\tTRUE\t/\tTRUE\t',
      'username a ', 'snmp-server ', 'sqlplus a/', 'radius-server a\n', 'form-data; name="a"\n', '334 UGFzc3dvcmQ6\n', 'echo a:', '$6$a', 'AUTH PLAIN a', 'a * ', ' password \n',
      '.env:3:DB_PASSWORD=a\n', 'a:', './', 'a.b-1-', '1:', 'a_1', '3→password: |\n', 'HEAD:',
      '**Password:** ', '**password** for a b ', '*', '_', '<b>', '`', 'API Key ', 'API key: a', 'password:\n', 'a password: \n', '密码：\n', '**密码',
      'set the password to ', 'password a1 ', 'log in as a ', 'my pass is ', 'the key is ', 'set a key to ', 'use a b c key ', 'token abcdefghijklmnop1 ', 'key for a b c ',
      'bcrypt.hash(', 'create_user(a,', 'bcrypt.hash([]byte(', '--a-password ', '--a-token a1 ', '"--a-secret","a",', '--a-',
      'jwt.sign(', 'jwt.sign(a,', 'signWith("', 'hmac.new([]byte(', 'secret = []byte(', 'JWT.encode a, ', 'secret:', '[]byte([]byte(', 'password:{', '"password":{"', 'password={value=', 'password={a=b\n', 'password:\n a: b\n', ' password:\n  value: a #\n']
      .map(function (unit) { return unit.repeat(Math.floor(300000 / unit.length)); })
      .concat(['name: password' + ' '.repeat(300000), 'DB_PASSWORD=' + '{a'.repeat(150000), 'DB_PASSWORD="$' + 'a-$'.repeat(100000) + '!"', 'DB_PASSWORD="$' + 'a['.repeat(150000) + '!"'])
      .forEach(function (text) {
        var started = cpuMs();
        Core.createVault().sanitize(text);
        Core.createVault().findKeyBlocks([text]);
        assert.ok(cpuMs() - started < 2000, JSON.stringify(text.slice(0, 20)) + ' took ' + Math.round(cpuMs() - started) + ' ms');
      });
  });
});
