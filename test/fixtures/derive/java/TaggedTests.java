package p;

import org.junit.jupiter.api.*;

// @Tag("AC-50") in a line comment
/* @Test @Tag("AC-51") in a block comment */
@Tag("AC-1")
class ClassTagged {
    @Test void a() { String s = "@Tag(\"AC-60\")"; }
    @Test @Tag("AC-2") void b() throws Exception { }
    @ParameterizedTest @ValueSource(ints = {1, 2}) @Tag("AC-3") void c(int x) { }
    void helper() { }
    @Nested @Tag("AC-4") class Inner {
        @Test void d() { Object o = String.class; }
    }
}

class Untagged {
    @Test void e() { }
    @Tag("AC-5") void notATest() { }
    @Test
    @Tags({@Tag("AC-6"), @Tag("AC-7")})
    public void f() { }
    @RepeatedTest(3) @Tag("AC-2") void g() { if (true) { } }
    @Test @Tag("not-an-ac") void h() { }
}
