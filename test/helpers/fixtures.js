'use strict';

// Fake credentials for the detector tests. They are assembled at runtime so that the repository never
// contains a literal token (secret scanners and push protection stay quiet), and none of them is real.

function join() {
  return Array.prototype.join.call(arguments, '');
}

function rep(chars, n) {
  return chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
}

var HEX = '0123456789abcdef';
var ALNUM = 'TESTONLYabcdefghijklmnopqrstuvwxyz0123456789';

// One fake token per provider with a fixed prefix (#18), in the documented shape.
var PROVIDER_TOKENS = {
  gitlabPat: join('glpat-', rep(ALNUM, 20)),
  gitlabDeploy: join('gldt-', rep(ALNUM, 20)),
  huggingFace: join('hf_', rep('TESTONLYabcdefghijklmnopqrstuvwxyz', 34)),
  groq: join('gsk_', rep(ALNUM, 52)),
  xai: join('xai-', rep(ALNUM, 80)),
  replicate: join('r8_', rep(ALNUM, 37)),
  perplexity: join('pplx-', rep(ALNUM, 48)),
  shopify: join('shpat_', rep(HEX, 32)),
  digitalOcean: join('dop_', 'v1_', rep(HEX, 64)),
  linear: join('lin_', 'api_', rep(ALNUM, 40)),
  notion: join('ntn_', rep(ALNUM, 46)),
  supabaseSecret: join('sb_', 'secret_', rep(ALNUM, 31)),
  supabasePat: join('sbp_', rep(HEX, 40)),
  doppler: join('dp.', 'pt.', rep(ALNUM, 43)),
  sentryToken: join('sntryu_', rep(HEX, 64)),
  sentryDsn: join('https://', rep(HEX, 32), '@o0.ingest.example.io/42'),
  twilio: join('SK', rep(HEX, 32)),
  telegram: join('1234567890', ':AA', rep(ALNUM, 33)),
  discord: join('M', rep(ALNUM, 23), '.', rep(ALNUM, 6), '.', rep(ALNUM, 27)),
  mailgun: join('key-', rep(HEX, 32)),
  atlassian: join('ATATT', '3x', rep(ALNUM, 180)),
  databricks: join('dapi', rep(HEX, 32)),
  postman: join('PMAK-', rep(HEX, 24), '-', rep(HEX, 34))
};

module.exports = {
  PROVIDER_TOKENS: PROVIDER_TOKENS,
  PEM: join('-----BEGIN ', 'RSA PRIVATE KEY-----\n', 'TESTONLYKEYMATERIAL\n', 'NOTAREALKEY\n', '-----END ', 'RSA PRIVATE KEY-----'),
  PGP: join('-----BEGIN PGP ', 'PRIVATE KEY BLOCK-----\n\n', rep('TESTONLYpgpKEY+/', 64), '\n', rep('NOTAREALkey0123/', 64), '\n=AbCd\n',
    '-----END PGP ', 'PRIVATE KEY BLOCK-----'),
  PPK: join('PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\nComment: deploy\nPublic-Lines: 2\n', rep('AAAAC3NzaC1lZDI1', 64), '\n',
    rep('TESTONLYpublic', 20), '\nPrivate-Lines: 1\n', rep('TESTONLYprivKEY0', 48), '\nPrivate-MAC: ', rep(HEX, 64)),
  AZURE_STORAGE: join('DefaultEndpointsProtocol=https;', 'AccountName=testonlyacct;', 'AccountKey=', 'TESTONLYkey0123456789==', ';EndpointSuffix=core.windows.net'),
  AZURE_SERVICE_BUS: join('Endpoint=sb://testonly.servicebus.windows.net/;', 'SharedAccessKeyName=RootManageSharedAccessKey;', 'SharedAccessKey=', 'TESTONLYkey012345='),
  AZURE_COSMOS: join('AccountEndpoint=https://testonly.documents.azure.com:443/;', 'AccountKey=', 'TESTONLYkey0123456789==;'),
  AZURE_IOT: join('HostName=testonly.azure-devices.net;', 'DeviceId=device-1;', 'SharedAccessKey=', 'TESTONLYkey012345='),
  AZURE_SQL: join('Server=tcp:testonly.database.windows.net,1433;', 'Database=app;User ID=admin;', 'Password=', 'TestOnly!Pass1;', 'Encrypt=True'),
  DB_URI: join('postgres://', 'admin:', 'TestOnlyPass!', '@10.0.0.5:5432/app'),
  MONGO_URI: join('mongodb+srv://', 'svc:', 'TestOnlyPass2', '@cluster0.example.net/db'),
  OPENAI_KEY: join('sk-', 'proj-', 'TESTONLY', 'abcdefghij', '0123456789'),
  ANTHROPIC_KEY: join('sk-', 'ant-api03-', 'TESTONLY', 'abcdefghij0123'),
  AWS_ACCESS_KEY: join('AKIA', 'TESTONLY', '23456789'),
  GITHUB_PAT: join('ghp_', 'TESTONLY', 'abcdefghij', 'klmnop'),
  GITHUB_FINE_GRAINED: join('github_', 'pat_', 'TESTONLY_', 'abcdefghij0123'),
  JWT: join('eyJ', 'hbGciOiJIUzI1NiJ9', '.', 'eyJ', 'zdWIiOiJ0ZXN0In0', '.', 'dGVzdC1zaWduYXR1cmU'),
  BEARER: join('TESTONLY', 'opaque', 'token', '0123'),
  STRIPE_KEY: join('rk_', 'test_', 'TESTONLY01234567'),
  STRIPE_WEBHOOK: join('whsec_', 'TESTONLY_0123456'),
  SLACK_TOKEN: join('xoxb-', 'TESTONLY-0000-abcd'),
  GOOGLE_API_KEY: join('AIza', 'TESTONLY_', 'abcdefghijklmnopqrstuvwxyz'),
  SENDGRID_KEY: join('SG.', 'TESTONLY01234567', '.', 'TESTONLY76543210'),
  NPM_TOKEN: join('npm_', 'TESTONLY', 'abcdefghij', '0123456789', 'ab'),
  PYPI_TOKEN: join('pypi-', 'TESTONLY_', 'abcdefghij_', '0123456789_', 'x'),
  EMAIL: 'devops@example-corp.io'
};
