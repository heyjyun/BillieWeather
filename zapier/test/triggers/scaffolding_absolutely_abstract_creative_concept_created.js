require('should');

const App = require('../../index');

describe('Trigger - scaffolding_absolutely_abstract_creative_concept_created', () => {
  it('should get an array', async () => {
    const event = { id: 7, name: 'from webhook' };
    const bundle = {
      cleanedRequest: { data: event },
    };

    const results = await App.triggers[
      'scaffolding_absolutely_abstract_creative_concept_created'
    ].operation.perform({}, bundle);
    results.should.eql([event]);
  });
});
