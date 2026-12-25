# RAR test archives

Taken from the unrar crate's test data
(<https://github.com/muja/unrar.rs/tree/master/data>, MIT or Apache-2.0),
since making RAR archives needs WinRAR:

- `crypted.rar`: RAR 4, `.gitignore` encrypted with the password `unrar`
- `encrypted-names.rar` (`comment-hpw-password.rar` there): RAR 5, file names
  and contents encrypted with the password `password`
- `solid.rar`: RAR 5, solid, `.gitignore`
- `volume.part1.rar` (`archive.part1.rar` there): the first volume of a split
  archive

The tests in `rar.rs` build the other archives they need (plain, folders,
`..` and links) themselves, as RAR 4 archives with stored entries.
