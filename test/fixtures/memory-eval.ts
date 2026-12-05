export interface EvalPerson {
  index: number;
  id: string;
  name: string;
  city: string;
  like: string;
}

export interface EvalQuestion {
  person: EvalPerson;
  question: string;
  expected: string;
  field: 'city' | 'like';
}

export const evalPeople: EvalPerson[] = Array.from({ length: 50 }, (_, index) => {
  const padded = String(index).padStart(2, '0');
  return {
    index,
    id: `eval-user-${padded}`,
    name: `Persona${padded}`,
    city: `Ciudad${padded}`,
    like: `Tema${padded}`,
  };
});

export const evalQuestions: EvalQuestion[] = evalPeople.map((person) =>
  person.index % 2 === 0
    ? {
        person,
        question: `¿Dónde vive ${person.name}?`,
        expected: person.city,
        field: 'city',
      }
    : {
        person,
        question: `¿Qué le gusta a ${person.name}?`,
        expected: person.like,
        field: 'like',
      },
);

export const evalFacts = evalPeople.flatMap((person) => [
  {
    person,
    predicate: 'name' as const,
    object: person.name,
    confidence: 0.9,
  },
  {
    person,
    predicate: 'lives_in' as const,
    object: person.city,
    confidence: 0.82,
  },
  {
    person,
    predicate: 'likes' as const,
    object: person.like,
    confidence: 0.75,
  },
]);
