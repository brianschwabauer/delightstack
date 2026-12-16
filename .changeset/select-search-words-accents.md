---
'@delightstack/components': patch
---

Select search keeps an option when every word of the query appears in its label, in any order, with case and accents ignored: "mabel aldridge" finds "Mabel Anne Aldridge" and "jose nunez" finds "José Núñez". Ranking is unchanged: labels that start with the query, then labels where every word starts a word, then the rest.
