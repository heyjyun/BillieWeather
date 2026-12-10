require('should');

const App = require('../../index');

describe('Create - create_scaffolding_absolutely_abstract_creative_concept', () => {
  it('should create an object', async () => {
    const previousBaseUrl = process.env.BASE_URL;
    process.env.BASE_URL = 'https://example.test';
    const expected = { id: 7, name: 'from zapier!' };
    let request;
    const bundle = {
      authData: {
        access_token: 'test-token',
        team_id: 'team-17',
      },
      inputData: { name: expected.name },
    };
    const z = {
      request: async (options) => {
        request = options;
        return { throwForStatus() {}, json: expected };
      },
    };

    try {
      const result = await App.creates[
        'create_scaffolding_absolutely_abstract_creative_concept'
      ].operation.perform(z, bundle);
      result.should.eql(expected);
      request.url.should.equal(
        'https://example.test/api/v1/teams/team-17/scaffolding/absolutely_abstract/creative_concepts'
      );
      request.headers.Authorization.should.equal('Bearer test-token');
    } finally {
      if (previousBaseUrl === undefined) delete process.env.BASE_URL;
      else process.env.BASE_URL = previousBaseUrl;
    }
  });
});
