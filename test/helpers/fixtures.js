'use strict';

// Fake credentials for the detector tests. They are assembled at runtime so that the repository never
// contains a literal token (secret scanners and push protection stay quiet), and none of them is real.

function join() {
  return Array.prototype.join.call(arguments, '');
}

module.exports = {
  PEM: join('-----BEGIN ', 'RSA PRIVATE KEY-----\n', 'TESTONLYKEYMATERIAL\n', 'NOTAREALKEY\n', '-----END ', 'RSA PRIVATE KEY-----'),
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
